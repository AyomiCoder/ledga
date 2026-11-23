package billing

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrLimited         = errors.New("limited mode: no days left")
	ErrUnknownBusiness = errors.New("unknown business")
)

func loadStatusForUpdate(ctx context.Context, tx pgx.Tx, businessID string) (Status, error) {
	var s Status
	err := tx.QueryRow(ctx, `
		SELECT trial_ends_at, days_remaining, grace_used
		FROM businesses WHERE id = $1 FOR UPDATE`, businessID).
		Scan(&s.TrialEndsAt, &s.DaysRemaining, &s.GraceUsed)
	if errors.Is(err, pgx.ErrNoRows) {
		return s, ErrUnknownBusiness
	}
	return s, err
}

// ConsumeDay records that the business transacted on date. The first call for
// a calendar day charges it (trial / paid day / grace day); later calls for
// the same date are free. Returns ErrLimited when the day can't be paid for,
// in which case nothing is recorded. Must run inside the caller's tx.
func ConsumeDay(ctx context.Context, tx pgx.Tx, businessID string, date time.Time, now time.Time) error {
	var used bool
	if err := tx.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM day_usage WHERE business_id = $1 AND date = $2)`,
		businessID, date).Scan(&used); err != nil {
		return err
	}
	if used {
		return nil
	}
	st, err := loadStatusForUpdate(ctx, tx, businessID)
	if err != nil {
		return err
	}
	charge, next := ChargeForNewDay(st, now)
	if charge == ChargeLimited {
		return ErrLimited
	}
	if next != st {
		if _, err := tx.Exec(ctx,
			`UPDATE businesses SET days_remaining = $2, grace_used = $3 WHERE id = $1`,
			businessID, next.DaysRemaining, next.GraceUsed); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO day_usage (business_id, date) VALUES ($1, $2)`, businessID, date)
	return err
}

// CreditResult reports what a purchase did.
type CreditResult struct {
	Duplicate     bool
	DaysBought    int
	DaysAdded     int
	DaysRemaining int
	GraceUsed     int
}

// CreditPurchase credits a verified payment exactly once per provider_ref.
func CreditPurchase(ctx context.Context, pool *pgxpool.Pool, businessID, providerRef string, amountKobo int64) (CreditResult, error) {
	var res CreditResult
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		st, err := loadStatusForUpdate(ctx, tx, businessID)
		if err != nil {
			return err
		}
		res.DaysBought = DaysForAmount(amountKobo)
		added, grace := ApplyPurchase(res.DaysBought, st.GraceUsed)
		tag, err := tx.Exec(ctx, `
			INSERT INTO day_purchases (business_id, provider_ref, amount_kobo, days_added)
			VALUES ($1, $2, $3, $4) ON CONFLICT (provider_ref) DO NOTHING`,
			businessID, providerRef, amountKobo, added)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			res = CreditResult{Duplicate: true, DaysRemaining: st.DaysRemaining, GraceUsed: st.GraceUsed}
			return nil
		}
		res.DaysAdded = added
		res.DaysRemaining = st.DaysRemaining + added
		res.GraceUsed = grace
		_, err = tx.Exec(ctx, `UPDATE businesses SET days_remaining = $2, grace_used = $3 WHERE id = $1`,
			businessID, res.DaysRemaining, res.GraceUsed)
		return err
	})
	return res, err
}
