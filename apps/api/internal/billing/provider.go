package billing

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

var (
	ErrBadSignature = errors.New("bad webhook signature")
	ErrBadPayload   = errors.New("bad webhook payload")
)

// Account is the dedicated virtual account a business pays into.
type Account struct {
	Number string `json:"number"`
	Bank   string `json:"bank"`
	Name   string `json:"name"`
}

// BusinessRef is what a provider needs to know about a business.
type BusinessRef struct {
	ID   string
	Name string
}

// WebhookEvent is a provider-neutral payment notification.
type WebhookEvent struct {
	ProviderRef string    `json:"provider_ref"`
	BusinessID  string    `json:"business_id"`
	AmountKobo  int64     `json:"amount_kobo"`
	PaidAt      time.Time `json:"paid_at"`
}

// Verification is the provider's own view of a transaction.
type Verification struct {
	Verified bool
	// AmountKobo as reported by the provider; 0 means "not reported", in
	// which case the webhook amount is used.
	AmountKobo int64
}

// PaymentProvider abstracts Paystack/Monnify/etc. Real adapters come later.
type PaymentProvider interface {
	CreateDedicatedAccount(ctx context.Context, b BusinessRef) (Account, error)
	VerifyTransaction(ctx context.Context, providerRef string) (Verification, error)
	// ParseWebhook authenticates and decodes a webhook request.
	ParseWebhook(r *http.Request) (WebhookEvent, error)
}

const SignatureHeader = "X-Signature"

// Sign returns hex(HMAC-SHA256(secret, body)).
func Sign(secret string, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write(body)
	return hex.EncodeToString(m.Sum(nil))
}

// VerifySignature checks a hex HMAC-SHA256 signature in constant time.
func VerifySignature(secret string, body []byte, sigHex string) bool {
	if secret == "" {
		return false
	}
	got, err := hex.DecodeString(strings.TrimSpace(sigHex))
	if err != nil {
		return false
	}
	m := hmac.New(sha256.New, []byte(secret))
	m.Write(body)
	return hmac.Equal(got, m.Sum(nil))
}

// FakeProvider is used in dev and tests. It speaks our neutral webhook format
// signed with the shared secret, and verifies every transaction.
type FakeProvider struct {
	WebhookSecret string
	MaxBodyBytes  int64 // default 1 MB
}

func (f FakeProvider) CreateDedicatedAccount(_ context.Context, b BusinessRef) (Account, error) {
	sum := sha256.Sum256([]byte(b.ID))
	digits := make([]byte, 10)
	for i := range digits {
		digits[i] = '0' + sum[i]%10
	}
	return Account{Number: string(digits), Bank: "Fake Bank (dev)", Name: "Ledjah / " + b.Name}, nil
}

func (f FakeProvider) VerifyTransaction(_ context.Context, ref string) (Verification, error) {
	if ref == "" {
		return Verification{}, errors.New("empty ref")
	}
	return Verification{Verified: true}, nil
}

func (f FakeProvider) ParseWebhook(r *http.Request) (WebhookEvent, error) {
	limit := f.MaxBodyBytes
	if limit <= 0 {
		limit = 1 << 20
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return WebhookEvent{}, fmt.Errorf("%w: %v", ErrBadPayload, err)
	}
	if int64(len(body)) > limit {
		return WebhookEvent{}, fmt.Errorf("%w: body too large", ErrBadPayload)
	}
	if !VerifySignature(f.WebhookSecret, body, r.Header.Get(SignatureHeader)) {
		return WebhookEvent{}, ErrBadSignature
	}
	var ev WebhookEvent
	if err := json.Unmarshal(body, &ev); err != nil {
		return WebhookEvent{}, fmt.Errorf("%w: %v", ErrBadPayload, err)
	}
	if ev.ProviderRef == "" || ev.BusinessID == "" || ev.AmountKobo <= 0 {
		return WebhookEvent{}, fmt.Errorf("%w: provider_ref, business_id and positive amount_kobo are required", ErrBadPayload)
	}
	return ev, nil
}
