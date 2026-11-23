package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"time"
)

const (
	OTPLength       = 6
	OTPTTL          = 5 * time.Minute
	OTPMaxAttempts  = 5
	OTPMaxPerHour   = 5
	OTPResendAfter  = 60 * time.Second
	SessionTTL      = 90 * 24 * time.Hour
	SessionTouchGap = time.Minute
)

var (
	ErrCodeExpired      = errors.New("code expired")
	ErrCodeConsumed     = errors.New("code already used")
	ErrCodeTooManyTries = errors.New("too many attempts")
	ErrCodeWrong        = errors.New("wrong code")
)

// GenerateCode returns a uniformly random 6-digit code from crypto/rand.
func GenerateCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

// HashCode hashes an OTP bound to its phone with a server-side pepper.
func HashCode(pepper, phone, code string) string {
	sum := sha256.Sum256([]byte(pepper + "|" + phone + "|" + code))
	return hex.EncodeToString(sum[:])
}

// OTPRecord is the stored state of one code.
type OTPRecord struct {
	Phone      string
	CodeHash   string
	ExpiresAt  time.Time
	Attempts   int
	ConsumedAt *time.Time
}

// CheckOTP decides whether code matches rec at time now. It does not mutate
// rec; callers increment attempts on ErrCodeWrong and set consumed_at on nil.
func CheckOTP(rec OTPRecord, pepper, code string, now time.Time) error {
	switch {
	case rec.ConsumedAt != nil:
		return ErrCodeConsumed
	case !now.Before(rec.ExpiresAt):
		return ErrCodeExpired
	case rec.Attempts >= OTPMaxAttempts:
		return ErrCodeTooManyTries
	}
	want := HashCode(pepper, rec.Phone, code)
	if subtle.ConstantTimeCompare([]byte(want), []byte(rec.CodeHash)) != 1 {
		return ErrCodeWrong
	}
	return nil
}

// NewSessionToken returns a random 32-byte token (hex) and its sha256 hash.
// Only the hash is stored; the raw token goes to the client once.
func NewSessionToken() (token, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	token = hex.EncodeToString(b)
	return token, HashToken(token), nil
}

func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
