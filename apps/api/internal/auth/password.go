package auth

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var (
	ErrWeakPassword    = errors.New("password must be 6 to 72 characters")
	ErrInvalidPassword = errors.New("wrong phone number or password")
	ErrTooManyLogins   = errors.New("too many failed sign-ins")
)

const (
	passwordIterations = 600_000 // OWASP's PBKDF2-SHA256 guidance
	passwordKeyLen     = 32
	PasswordMinLen     = 6
	PasswordMaxLen     = 72
	// LoginMaxFailures wrong passwords per phone within LoginWindow before sign-in is paused.
	LoginMaxFailures = 5
	LoginWindow      = 15 * time.Minute
)

// HashPassword returns "pbkdf2-sha256$<iterations>$<salt>$<hash>" (base64, no padding).
func HashPassword(password string) (string, error) {
	if n := len(password); n < PasswordMinLen || n > PasswordMaxLen {
		return "", ErrWeakPassword
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, passwordIterations, passwordKeyLen)
	if err != nil {
		return "", err
	}
	enc := base64.RawStdEncoding
	return fmt.Sprintf("pbkdf2-sha256$%d$%s$%s", passwordIterations, enc.EncodeToString(salt), enc.EncodeToString(key)), nil
}

// CheckPassword compares in constant time. A malformed hash never matches.
func CheckPassword(stored, password string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2-sha256" {
		return false
	}
	iter, err := strconv.Atoi(parts[1])
	if err != nil || iter < 1 {
		return false
	}
	enc := base64.RawStdEncoding
	salt, err1 := enc.DecodeString(parts[2])
	want, err2 := enc.DecodeString(parts[3])
	if err1 != nil || err2 != nil {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, password, salt, iter, len(want))
	return err == nil && subtle.ConstantTimeCompare(got, want) == 1
}

// dummyHash is checked when the phone has no password, so a missing account takes as long as a wrong password.
var dummyHash, _ = HashPassword("not-a-real-password")

// SetPassword sets or replaces the user's password.
func (s *Service) SetPassword(ctx context.Context, userID, password string) error {
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(ctx, `UPDATE users SET password_hash = $2 WHERE id = $1`, userID, hash)
	return err
}

// HasPassword reports whether the user has set a password.
func (s *Service) HasPassword(ctx context.Context, userID string) (bool, error) {
	var has bool
	err := s.DB.QueryRow(ctx, `SELECT password_hash IS NOT NULL FROM users WHERE id = $1`, userID).Scan(&has)
	return has, err
}

// LoginWithPassword signs in with phone + password and returns a new session token.
// Wrong passwords are counted per phone; after LoginMaxFailures in LoginWindow it refuses for a while.
func (s *Service) LoginWithPassword(ctx context.Context, phone, password string) (string, User, error) {
	now := s.now()
	var failures int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM login_failures WHERE phone = $1 AND created_at > $2`,
		phone, now.Add(-LoginWindow)).Scan(&failures); err != nil {
		return "", User{}, err
	}
	if failures >= LoginMaxFailures {
		return "", User{}, ErrTooManyLogins
	}

	var (
		user User
		hash *string
	)
	err := s.DB.QueryRow(ctx, `SELECT id, phone, role, business_id, outlet_id, password_hash FROM users WHERE phone = $1`, phone).
		Scan(&user.ID, &user.Phone, &user.Role, &user.BusinessID, &user.OutletID, &hash)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", User{}, err
	}
	stored := dummyHash
	if hash != nil {
		stored = *hash
	}
	if !CheckPassword(stored, password) || hash == nil {
		if _, err := s.DB.Exec(ctx, `INSERT INTO login_failures (phone, created_at) VALUES ($1, $2)`, phone, now); err != nil {
			return "", User{}, err
		}
		return "", User{}, ErrInvalidPassword
	}

	token, tokenHash, err := NewSessionToken()
	if err != nil {
		return "", User{}, err
	}
	_, err = s.DB.Exec(ctx, `
		INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
		VALUES ($1, $2, $3, $3, $4)`, tokenHash, user.ID, now, now.Add(SessionTTL))
	if err != nil {
		return "", User{}, err
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM login_failures WHERE phone = $1`, phone)
	return token, user, nil
}

// ErrPhoneTaken is returned by Register when the phone already has an account.
var ErrPhoneTaken = errors.New("this phone number already has an account")

// Register creates an account with phone + password and signs it in. Used while there is no SMS provider,
// so the phone number is not confirmed. An existing account is never taken over: that phone gets ErrPhoneTaken.
func (s *Service) Register(ctx context.Context, phone, password string) (string, User, error) {
	hash, err := HashPassword(password)
	if err != nil {
		return "", User{}, err
	}
	now := s.now()
	var user User
	err = s.DB.QueryRow(ctx, `
		INSERT INTO users (phone, role, password_hash) VALUES ($1, 'owner', $2)
		ON CONFLICT (phone) DO NOTHING
		RETURNING id, phone, role, business_id, outlet_id`, phone, hash).
		Scan(&user.ID, &user.Phone, &user.Role, &user.BusinessID, &user.OutletID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", User{}, ErrPhoneTaken
	}
	if err != nil {
		return "", User{}, err
	}
	token, tokenHash, err := NewSessionToken()
	if err != nil {
		return "", User{}, err
	}
	_, err = s.DB.Exec(ctx, `
		INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
		VALUES ($1, $2, $3, $3, $4)`, tokenHash, user.ID, now, now.Add(SessionTTL))
	if err != nil {
		return "", User{}, err
	}
	return token, user, nil
}
