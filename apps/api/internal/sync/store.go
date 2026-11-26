package sync

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ledjah/api/internal/billing"
)

// Scope is who is syncing. OutletID always comes from the session, never the
// client payload.
type Scope struct {
	UserID     string
	BusinessID string
	OutletID   string
}

type PushRequest struct {
	Days      []Day      `json:"days"`
	Entries   []Entry    `json:"entries"`
	RateCards []RateCard `json:"rate_cards"`
}

type Accepted struct {
	Days      []string `json:"days"`
	Entries   []string `json:"entries"`
	RateCards int      `json:"rate_cards"`
}

type PushResult struct {
	Accepted Accepted    `json:"accepted"`
	Rejected []Rejection `json:"rejected"`
	// Cursor is the outlet's highest server_seq after this push.
	Cursor int64 `json:"cursor"`
}

// Push stores days, then rate cards, then entries, in one transaction.
// Pushes for one outlet are serialised with an advisory lock, so server_seq
// values for an outlet become visible in order and pull cursors never skip.
func Push(ctx context.Context, pool *pgxpool.Pool, sc Scope, req PushRequest, now time.Time) (PushResult, error) {
	var res PushResult
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		res = PushResult{Accepted: Accepted{Days: []string{}, Entries: []string{}}, Rejected: []Rejection{}}
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('sync:' || $1))`, sc.OutletID); err != nil {
			return err
		}
		for i := range req.Days {
			rej, err := pushDay(ctx, tx, sc, &req.Days[i])
			if err != nil {
				return err
			}
			if rej != nil {
				res.Rejected = append(res.Rejected, *rej)
			} else {
				res.Accepted.Days = append(res.Accepted.Days, req.Days[i].ID)
			}
		}
		for i := range req.RateCards {
			rej, err := pushRateCard(ctx, tx, sc, &req.RateCards[i])
			if err != nil {
				return err
			}
			if rej != nil {
				res.Rejected = append(res.Rejected, *rej)
			} else {
				res.Accepted.RateCards++
			}
		}
		dayDates := map[string]time.Time{}
		for i := range req.Entries {
			rej, err := pushEntry(ctx, tx, sc, &req.Entries[i], dayDates, now)
			if err != nil {
				return err
			}
			if rej != nil {
				res.Rejected = append(res.Rejected, *rej)
			} else {
				res.Accepted.Entries = append(res.Accepted.Entries, req.Entries[i].ID)
			}
		}
		return tx.QueryRow(ctx, `SELECT COALESCE(GREATEST(
			(SELECT max(server_seq) FROM business_days WHERE outlet_id = $1),
			(SELECT max(server_seq) FROM entries WHERE outlet_id = $1),
			(SELECT max(server_seq) FROM rate_cards WHERE outlet_id = $1)), 0)`, sc.OutletID).Scan(&res.Cursor)
	})
	return res, err
}

func pushDay(ctx context.Context, tx pgx.Tx, sc Scope, d *Day) (*Rejection, error) {
	date, rej := ValidateDay(d)
	if rej != nil {
		return rej, nil
	}
	var (
		outletID  string
		curDate   time.Time
		closedAt  *time.Time
		closeCash *int64
		closeFlt  *int64
		updatedAt time.Time
	)
	err := tx.QueryRow(ctx, `
		SELECT outlet_id, date, closed_at, closing_cash_kobo, closing_float_kobo, client_updated_at
		FROM business_days WHERE id = $1 FOR UPDATE`, d.ID).
		Scan(&outletID, &curDate, &closedAt, &closeCash, &closeFlt, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		// Several pages may share a date (signed off early, then reopened); billing still counts the date once.
		_, err = tx.Exec(ctx, `
			INSERT INTO business_days (id, outlet_id, page_no, date, opening_cash_kobo, opening_float_kobo,
				closing_cash_kobo, closing_float_kobo, closed_at, client_updated_at, pos)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
			d.ID, sc.OutletID, d.PageNo, date, d.OpeningCashKobo, d.OpeningFloatKobo,
			d.ClosingCashKobo, d.ClosingFloatKobo, d.ClosedAt, d.UpdatedAt, posJSON(d.Pos))
		return nil, err
	}
	if err != nil {
		return nil, err
	}
	switch {
	case outletID != sc.OutletID:
		return reject(d.ID, CodeIDConflict, "id belongs to another outlet"), nil
	case !curDate.Equal(date):
		return reject(d.ID, CodeInvalidDay, "a day's date can't change"), nil
	case closedAt != nil:
		// Closed days are frozen; corrections come as new entries. A resend
		// of the same close is a harmless no-op.
		if d.ClosedAt != nil && eqPtr(d.ClosingCashKobo, closeCash) && eqPtr(d.ClosingFloatKobo, closeFlt) {
			return nil, nil
		}
		return reject(d.ID, CodeDayClosed, "day is closed; record corrections as new entries"), nil
	case d.ClosedAt == nil && !d.UpdatedAt.After(updatedAt):
		return nil, nil // stale edit of an open day: last write wins
	}
	// Open on the server: apply the edit, or the first close (which always wins).
	_, err = tx.Exec(ctx, `
		UPDATE business_days SET page_no = $2, opening_cash_kobo = $3, opening_float_kobo = $4,
			closing_cash_kobo = $5, closing_float_kobo = $6, closed_at = $7,
			client_updated_at = $8, pos = $9, server_seq = nextval('sync_seq')
		WHERE id = $1`,
		d.ID, d.PageNo, d.OpeningCashKobo, d.OpeningFloatKobo,
		d.ClosingCashKobo, d.ClosingFloatKobo, d.ClosedAt, d.UpdatedAt, posJSON(d.Pos))
	return nil, err
}

// posJSON stores a page's POS list as JSONB, or NULL for single-POS pages.
func posJSON(p []DayPos) []byte {
	if len(p) == 0 {
		return nil
	}
	b, _ := json.Marshal(p) // plain structs: can't fail
	return b
}

func eqPtr(a, b *int64) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

func pushRateCard(ctx context.Context, tx pgx.Tx, sc Scope, rc *RateCard) (*Rejection, error) {
	if rej := ValidateRateCard(rc); rej != nil {
		return rej, nil
	}
	bands, err := json.Marshal(rc.Bands)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO rate_cards (outlet_id, kind, bands, default_charge_method, updated_at)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (outlet_id, kind) DO UPDATE SET
			bands = EXCLUDED.bands,
			default_charge_method = EXCLUDED.default_charge_method,
			updated_at = EXCLUDED.updated_at,
			server_seq = nextval('sync_seq')
		WHERE rate_cards.updated_at < EXCLUDED.updated_at`,
		sc.OutletID, rc.Kind, bands, rc.DefaultChargeMethod, rc.UpdatedAt)
	return nil, err
}

func pushEntry(ctx context.Context, tx pgx.Tx, sc Scope, e *Entry, dayDates map[string]time.Time, now time.Time) (*Rejection, error) {
	if rej := ValidateEntry(e); rej != nil {
		return rej, nil
	}
	var owner string
	err := tx.QueryRow(ctx, `SELECT outlet_id FROM entries WHERE id = $1`, e.ID).Scan(&owner)
	switch {
	case err == nil && owner == sc.OutletID:
		return nil, nil // already stored: resends are no-ops
	case err == nil:
		return reject(e.ID, CodeIDConflict, "id belongs to another outlet"), nil
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}

	date, ok := dayDates[e.DayID]
	if !ok {
		err := tx.QueryRow(ctx, `SELECT date FROM business_days WHERE id = $1 AND outlet_id = $2`, e.DayID, sc.OutletID).Scan(&date)
		if errors.Is(err, pgx.ErrNoRows) {
			return reject(e.ID, CodeUnknownDay, "day_id %s is not a day of this outlet", e.DayID), nil
		}
		if err != nil {
			return nil, err
		}
		dayDates[e.DayID] = date
	}

	if e.IsBillable() {
		err := billing.ConsumeDay(ctx, tx, sc.BusinessID, date, now)
		if errors.Is(err, billing.ErrLimited) {
			return reject(e.ID, CodeLimitedMode, "no days left: buy days to record new transactions"), nil
		}
		if err != nil {
			return nil, err
		}
	}

	_, err = tx.Exec(ctx, `
		INSERT INTO entries (id, outlet_id, day_id, user_id, type, amount_kobo, charge_kobo, fee_kobo,
			charge_method, charge_custom, status, link_kind, link_id, adjustment_reason,
			cash_delta_kobo, float_delta_kobo, customer_phone, reference, note, created_at, received_at, pos_id, paid_with)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
		ON CONFLICT (id) DO NOTHING`,
		e.ID, sc.OutletID, e.DayID, sc.UserID, e.Type, e.AmountKobo, e.ChargeKobo, e.FeeKobo,
		e.ChargeMethod, e.ChargeCustom, e.Status, e.LinkKind, e.LinkID, e.AdjustmentReason,
		e.CashDeltaKobo, e.FloatDeltaKobo, e.CustomerPhone, e.Reference, e.Note, e.CreatedAt, now, e.PosID, e.PaidWith)
	if err != nil || !isBalanceUpdate(e) {
		return nil, err
	}
	account := "cash"
	if e.FloatDeltaKobo != nil {
		account = "pos"
		if e.PosID != nil {
			account = *e.PosID
		}
	}
	before := *e.BalanceBeforeKobo
	_, err = tx.Exec(ctx, `
		INSERT INTO audit_log (business_id, outlet_id, user_id, action, day_id, entry_id, account, before_kobo, after_kobo, created_at, received_at)
		VALUES ($1, $2, $3, 'balance_update', $4, $5, $6, $7, $8, $9, $10)`,
		sc.BusinessID, sc.OutletID, sc.UserID, e.DayID, e.ID, account, before, before+deref(e.CashDeltaKobo)+deref(e.FloatDeltaKobo), e.CreatedAt, now)
	return nil, err
}

const PullLimit = 1000

type PullResult struct {
	Days      []Day      `json:"days"`
	Entries   []Entry    `json:"entries"`
	RateCards []RateCard `json:"rate_cards"`
	Cursor    int64      `json:"cursor"`
	More      bool       `json:"more"`
}

// Pull returns the outlet's rows with server_seq > since, from one snapshot.
// If any type hits the cap, the cursor stops at the lowest capped seq and
// rows beyond it are held back for the next pull, so nothing is skipped.
func Pull(ctx context.Context, pool *pgxpool.Pool, outletID string, since int64, limit int) (PullResult, error) {
	if limit <= 0 {
		limit = PullLimit
	}
	res := PullResult{Days: []Day{}, Entries: []Entry{}, RateCards: []RateCard{}, Cursor: since}
	err := pgx.BeginTxFunc(ctx, pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, outlet_id, page_no, date, opening_cash_kobo, opening_float_kobo,
				closing_cash_kobo, closing_float_kobo, closed_at, client_updated_at, server_seq, pos
			FROM business_days WHERE outlet_id = $1 AND server_seq > $2
			ORDER BY server_seq LIMIT $3`, outletID, since, limit+1)
		if err != nil {
			return err
		}
		res.Days, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (Day, error) {
			var (
				d    Day
				date time.Time
				pos  []byte
			)
			err := r.Scan(&d.ID, &d.OutletID, &d.PageNo, &date, &d.OpeningCashKobo, &d.OpeningFloatKobo,
				&d.ClosingCashKobo, &d.ClosingFloatKobo, &d.ClosedAt, &d.UpdatedAt, &d.ServerSeq, &pos)
			d.Date = date.Format(time.DateOnly)
			if err == nil && len(pos) > 0 {
				err = json.Unmarshal(pos, &d.Pos)
			}
			return d, err
		})
		if err != nil {
			return err
		}

		rows, err = tx.Query(ctx, `
			SELECT id, outlet_id, day_id, user_id, type, amount_kobo, charge_kobo, fee_kobo,
				charge_method, charge_custom, status, link_kind, link_id, adjustment_reason,
				cash_delta_kobo, float_delta_kobo, customer_phone, reference, note,
				created_at, server_seq, received_at, pos_id, paid_with
			FROM entries WHERE outlet_id = $1 AND server_seq > $2
			ORDER BY server_seq LIMIT $3`, outletID, since, limit+1)
		if err != nil {
			return err
		}
		res.Entries, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (Entry, error) {
			var e Entry
			err := r.Scan(&e.ID, &e.OutletID, &e.DayID, &e.UserID, &e.Type, &e.AmountKobo, &e.ChargeKobo, &e.FeeKobo,
				&e.ChargeMethod, &e.ChargeCustom, &e.Status, &e.LinkKind, &e.LinkID, &e.AdjustmentReason,
				&e.CashDeltaKobo, &e.FloatDeltaKobo, &e.CustomerPhone, &e.Reference, &e.Note,
				&e.CreatedAt, &e.ServerSeq, &e.ReceivedAt, &e.PosID, &e.PaidWith)
			return e, err
		})
		if err != nil {
			return err
		}

		rows, err = tx.Query(ctx, `
			SELECT kind, bands, default_charge_method, updated_at, server_seq
			FROM rate_cards WHERE outlet_id = $1 AND server_seq > $2
			ORDER BY server_seq LIMIT $3`, outletID, since, limit+1)
		if err != nil {
			return err
		}
		res.RateCards, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (RateCard, error) {
			var rc RateCard
			err := r.Scan(&rc.Kind, &rc.Bands, &rc.DefaultChargeMethod, &rc.UpdatedAt, &rc.ServerSeq)
			return rc, err
		})
		return err
	})
	if err != nil {
		return PullResult{}, err
	}
	res.applyCap(since, limit)
	return res, nil
}

// applyCap trims each list to limit and computes the cursor.
func (res *PullResult) applyCap(since int64, limit int) {
	const noCap = int64(1<<63 - 1)
	capAt := noCap
	if len(res.Days) > limit {
		res.Days = res.Days[:limit]
		capAt = min(capAt, res.Days[limit-1].ServerSeq)
	}
	if len(res.Entries) > limit {
		res.Entries = res.Entries[:limit]
		capAt = min(capAt, res.Entries[limit-1].ServerSeq)
	}
	if len(res.RateCards) > limit {
		res.RateCards = res.RateCards[:limit]
		capAt = min(capAt, res.RateCards[limit-1].ServerSeq)
	}
	res.More = capAt != noCap
	if res.More {
		res.Days = keepUpTo(res.Days, capAt, func(d Day) int64 { return d.ServerSeq })
		res.Entries = keepUpTo(res.Entries, capAt, func(e Entry) int64 { return e.ServerSeq })
		res.RateCards = keepUpTo(res.RateCards, capAt, func(r RateCard) int64 { return r.ServerSeq })
		res.Cursor = capAt
		return
	}
	res.Cursor = since
	for _, d := range res.Days {
		res.Cursor = max(res.Cursor, d.ServerSeq)
	}
	for _, e := range res.Entries {
		res.Cursor = max(res.Cursor, e.ServerSeq)
	}
	for _, r := range res.RateCards {
		res.Cursor = max(res.Cursor, r.ServerSeq)
	}
}

func keepUpTo[T any](xs []T, maxSeq int64, seq func(T) int64) []T {
	out := xs[:0]
	for _, x := range xs {
		if seq(x) <= maxSeq {
			out = append(out, x)
		}
	}
	return out
}
