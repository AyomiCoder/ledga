package auth

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ledjah/api/internal/sms"
)

var (
	ErrRateLimited = errors.New("too many codes requested")
	ErrInvalidCode = errors.New("invalid code")
	ErrNoSession   = errors.New("no valid session")
	ErrSMSFailed   = errors.New("could not send sms")
)

// User is the authenticated person. BusinessID/OutletID are nil until the
// user creates a business.
type User struct {
	ID         string  `json:"id"`
	Phone      string  `json:"phone"`
	Role       string  `json:"role"`
	BusinessID *string `json:"business_id"`
	OutletID   *string `json:"outlet_id"`
}

// Session is a loaded, valid session.
type Session struct {
	TokenHash string
	User      User
}

type Service struct {
	DB     *pgxpool.Pool
	SMS    sms.Sender
	Pepper string
	Log    *slog.Logger
	Dev    bool             // log OTP codes
	Now    func() time.Time // injectable clock; defaults to time.Now
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// RequestOTP creates and sends a code for an already-normalised phone.
// In dev it also returns the code, so it can be shown without an SMS provider; in prod devCode is always "".
func (s *Service) RequestOTP(ctx context.Context, phone string) (devCode string, err error) {
	code, err := GenerateCode()
	if err != nil {
		return "", err
	}
	now := s.now()
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		// Serialise requests per phone so the hourly count can't be raced.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('otp:' || $1))`, phone); err != nil {
			return err
		}
		var recent int
		if err := tx.QueryRow(ctx,
			`SELECT count(*) FROM otp_codes WHERE phone = $1 AND created_at > $2`,
			phone, now.Add(-time.Hour)).Scan(&recent); err != nil {
			return err
		}
		if recent >= OTPMaxPerHour {
			return ErrRateLimited
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO otp_codes (phone, code_hash, expires_at, created_at) VALUES ($1, $2, $3, $4)`,
			phone, HashCode(s.Pepper, phone, code), now.Add(OTPTTL), now)
		return err
	})
	if err != nil {
		return "", err
	}
	if s.Dev {
		s.Log.InfoContext(ctx, "dev otp code", "phone", phone, "code", code)
		devCode = code
	}
	msg := fmt.Sprintf("Your Ledjah code is %s. It expires in 5 minutes. Do not share it.", code)
	if err := s.SMS.Send(ctx, phone, msg); err != nil {
		s.Log.ErrorContext(ctx, "sms send failed", "phone", phone, "err", err)
		return "", ErrSMSFailed
	}
	return devCode, nil
}

// Verify checks the latest code for phone. On success it upserts the user
// (role owner) and returns a new raw session token.
func (s *Service) Verify(ctx context.Context, phone, code string) (string, User, error) {
	now := s.now()
	var (
		token string
		user  User
	)
	wrong := false
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var (
			id  int64
			rec = OTPRecord{Phone: phone}
		)
		err := tx.QueryRow(ctx, `
			SELECT id, code_hash, expires_at, attempts, consumed_at
			FROM otp_codes WHERE phone = $1
			ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`, phone).
			Scan(&id, &rec.CodeHash, &rec.ExpiresAt, &rec.Attempts, &rec.ConsumedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidCode
		}
		if err != nil {
			return err
		}
		switch err := CheckOTP(rec, s.Pepper, code, now); {
		case errors.Is(err, ErrCodeWrong):
			// Record the failed attempt; commit it, then report invalid.
			if _, err := tx.Exec(ctx, `UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1`, id); err != nil {
				return err
			}
			wrong = true
			return nil
		case err != nil:
			return ErrInvalidCode
		}
		if _, err := tx.Exec(ctx, `UPDATE otp_codes SET consumed_at = $2 WHERE id = $1`, id, now); err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO users (phone, role) VALUES ($1, 'owner')
			ON CONFLICT (phone) DO UPDATE SET phone = EXCLUDED.phone
			RETURNING id, phone, role, business_id, outlet_id`, phone).
			Scan(&user.ID, &user.Phone, &user.Role, &user.BusinessID, &user.OutletID)
		if err != nil {
			return err
		}
		var hash string
		token, hash, err = NewSessionToken()
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
			VALUES ($1, $2, $3, $3, $4)`, hash, user.ID, now, now.Add(SessionTTL))
		return err
	})
	if err != nil {
		return "", User{}, err
	}
	if wrong {
		return "", User{}, ErrInvalidCode
	}
	return token, user, nil
}

// Authenticate loads the session for a raw bearer token and bumps
// last_seen_at at most once per SessionTouchGap.
func (s *Service) Authenticate(ctx context.Context, token string) (Session, error) {
	if token == "" {
		return Session{}, ErrNoSession
	}
	now := s.now()
	sess := Session{TokenHash: HashToken(token)}
	var lastSeen time.Time
	err := s.DB.QueryRow(ctx, `
		SELECT u.id, u.phone, u.role, u.business_id, u.outlet_id, s.last_seen_at
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1 AND s.expires_at > $2`, sess.TokenHash, now).
		Scan(&sess.User.ID, &sess.User.Phone, &sess.User.Role, &sess.User.BusinessID, &sess.User.OutletID, &lastSeen)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrNoSession
	}
	if err != nil {
		return Session{}, err
	}
	if now.Sub(lastSeen) >= SessionTouchGap {
		if _, err := s.DB.Exec(ctx, `UPDATE sessions SET last_seen_at = $2 WHERE token_hash = $1`, sess.TokenHash, now); err != nil {
			s.Log.WarnContext(ctx, "touch session failed", "err", err)
		}
	}
	return sess, nil
}

func (s *Service) Logout(ctx context.Context, tokenHash string) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM sessions WHERE token_hash = $1`, tokenHash)
	return err
}
