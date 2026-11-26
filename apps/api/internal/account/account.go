// Package account holds businesses and outlets.
package account

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ledjah/api/internal/billing"
)

var (
	ErrAlreadyHasBusiness = errors.New("user already has a business")
	ErrNotFound           = errors.New("not found")
)

type Business struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	Provider      string    `json:"provider"`
	ProviderOther *string   `json:"provider_other"`
	Language      string    `json:"language"`
	TrialEndsAt   time.Time `json:"trial_ends_at"`
	DaysRemaining int       `json:"days_remaining"`
	GraceUsed     int       `json:"grace_used"`
	CreatedAt     time.Time `json:"created_at"`
}

func (b Business) Status() billing.Status {
	return billing.Status{TrialEndsAt: b.TrialEndsAt, DaysRemaining: b.DaysRemaining, GraceUsed: b.GraceUsed}
}

type Outlet struct {
	ID         string    `json:"id"`
	BusinessID string    `json:"business_id"`
	Name       string    `json:"name"`
	CreatedAt  time.Time `json:"created_at"`
}

var (
	Providers = map[string]bool{"moniepoint": true, "opay": true, "palmpay": true, "other": true}
	Languages = map[string]bool{"en": true, "pcm": true, "yo": true, "ha": true, "ig": true}
)

type NewBusiness struct {
	Name          string  `json:"name"`
	Provider      string  `json:"provider"`
	ProviderOther *string `json:"provider_other"`
	Language      string  `json:"language"`
}

// Validate normalises and checks input; it returns a field-specific message.
func (n *NewBusiness) Validate() error {
	n.Name = strings.TrimSpace(n.Name)
	if n.Name == "" || len(n.Name) > 120 {
		return errors.New("name is required (max 120 characters)")
	}
	if !Providers[n.Provider] {
		return errors.New("provider must be one of moniepoint, opay, palmpay, other")
	}
	if n.ProviderOther != nil {
		v := strings.TrimSpace(*n.ProviderOther)
		if v == "" || n.Provider != "other" {
			n.ProviderOther = nil
		} else if len(v) > 60 {
			return errors.New("provider_other is too long (max 60 characters)")
		} else {
			n.ProviderOther = &v
		}
	}
	if !Languages[n.Language] {
		return errors.New("language must be one of en, pcm, yo, ha, ig")
	}
	return nil
}

const businessCols = `id, name, provider, provider_other, language, trial_ends_at, days_remaining, grace_used, created_at`

func scanBusiness(row pgx.Row) (Business, error) {
	var b Business
	err := row.Scan(&b.ID, &b.Name, &b.Provider, &b.ProviderOther, &b.Language, &b.TrialEndsAt, &b.DaysRemaining, &b.GraceUsed, &b.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return b, ErrNotFound
	}
	return b, err
}

func GetBusiness(ctx context.Context, db *pgxpool.Pool, id string) (Business, error) {
	return scanBusiness(db.QueryRow(ctx, `SELECT `+businessCols+` FROM businesses WHERE id = $1`, id))
}

func GetOutlet(ctx context.Context, db *pgxpool.Pool, id string) (Outlet, error) {
	var o Outlet
	err := db.QueryRow(ctx, `SELECT id, business_id, name, created_at FROM outlets WHERE id = $1`, id).
		Scan(&o.ID, &o.BusinessID, &o.Name, &o.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return o, ErrNotFound
	}
	return o, err
}

// CreateBusiness creates the business (14-day trial), its single outlet, and
// links the user to both. Fails with ErrAlreadyHasBusiness if the user has one.
func CreateBusiness(ctx context.Context, db *pgxpool.Pool, userID string, n NewBusiness, now time.Time) (Business, Outlet, error) {
	var (
		b Business
		o Outlet
	)
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var existing *string
		if err := tx.QueryRow(ctx, `SELECT business_id FROM users WHERE id = $1 FOR UPDATE`, userID).Scan(&existing); err != nil {
			return err
		}
		if existing != nil {
			return ErrAlreadyHasBusiness
		}
		var err error
		b, err = scanBusiness(tx.QueryRow(ctx, `
			INSERT INTO businesses (name, provider, provider_other, language, trial_ends_at, created_at)
			VALUES ($1, $2, $3, $4, $5, $6) RETURNING `+businessCols,
			n.Name, n.Provider, n.ProviderOther, n.Language, now.Add(billing.TrialLength), now))
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO outlets (business_id, name, created_at) VALUES ($1, $2, $3)
			RETURNING id, business_id, name, created_at`, b.ID, b.Name, now).
			Scan(&o.ID, &o.BusinessID, &o.Name, &o.CreatedAt)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE users SET business_id = $2, outlet_id = $3 WHERE id = $1`, userID, b.ID, o.ID)
		return err
	})
	return b, o, err
}

// CleanName trims a business name and checks its length (1–120 characters).
func CleanName(name string) (string, error) {
	n := strings.TrimSpace(name)
	if n == "" || len(n) > 120 {
		return "", errors.New("name is required (max 120 characters)")
	}
	return n, nil
}

// Rename changes a business's display name.
func Rename(ctx context.Context, db *pgxpool.Pool, businessID, name string) (Business, error) {
	n, err := CleanName(name)
	if err != nil {
		return Business{}, err
	}
	return scanBusiness(db.QueryRow(ctx,
		`UPDATE businesses SET name = $2 WHERE id = $1 RETURNING `+businessCols, businessID, n))
}
