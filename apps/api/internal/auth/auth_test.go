package auth

import (
	"errors"
	"regexp"
	"testing"
	"time"
)

func TestNormalizePhone(t *testing.T) {
	cases := []struct {
		in, want string
		ok       bool
	}{
		{"08031234567", "+2348031234567", true},
		{"8031234567", "+2348031234567", true},
		{"2348031234567", "+2348031234567", true},
		{"+2348031234567", "+2348031234567", true},
		{"+234 803 123 4567", "+2348031234567", true},
		{"+234 (0) 803-123-4567", "+2348031234567", true},
		{" 0703 123 4567 ", "+2347031234567", true},
		{"09012345678", "+2349012345678", true},
		{"08131234567", "+2348131234567", true},
		{"", "", false},
		{"0803123456", "", false},     // too short
		{"080312345678", "", false},   // too long
		{"06031234567", "", false},    // doesn't start 7/8/9
		{"+2346031234567", "", false}, // landline-ish prefix
		{"+14155550123", "", false},   // not Nigerian
		{"0803123456a", "", false},
		{"0803+1234567", "", false},
		{"++2348031234567", "", false},
	}
	for _, c := range cases {
		got, err := NormalizePhone(c.in)
		if c.ok && (err != nil || got != c.want) {
			t.Errorf("NormalizePhone(%q) = %q, %v; want %q", c.in, got, err, c.want)
		}
		if !c.ok && err == nil {
			t.Errorf("NormalizePhone(%q) = %q; want error", c.in, got)
		}
	}
}

func TestGenerateCode(t *testing.T) {
	re := regexp.MustCompile(`^\d{6}$`)
	seen := map[string]bool{}
	for range 200 {
		c, err := GenerateCode()
		if err != nil {
			t.Fatal(err)
		}
		if !re.MatchString(c) {
			t.Fatalf("bad code %q", c)
		}
		seen[c] = true
	}
	if len(seen) < 190 {
		t.Fatalf("codes look non-random: %d unique of 200", len(seen))
	}
}

func TestCheckOTP(t *testing.T) {
	const pepper, phone, code = "pep", "+2348031234567", "123456"
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	base := OTPRecord{Phone: phone, CodeHash: HashCode(pepper, phone, code), ExpiresAt: now.Add(OTPTTL)}

	if err := CheckOTP(base, pepper, code, now); err != nil {
		t.Fatalf("valid code rejected: %v", err)
	}
	if err := CheckOTP(base, pepper, "654321", now); !errors.Is(err, ErrCodeWrong) {
		t.Fatalf("wrong code: got %v", err)
	}
	if err := CheckOTP(base, "other-pepper", code, now); !errors.Is(err, ErrCodeWrong) {
		t.Fatalf("pepper must matter: got %v", err)
	}
	if err := CheckOTP(base, pepper, code, now.Add(OTPTTL)); !errors.Is(err, ErrCodeExpired) {
		t.Fatalf("expired: got %v", err)
	}
	if err := CheckOTP(base, pepper, code, now.Add(OTPTTL-time.Second)); err != nil {
		t.Fatalf("just before expiry: got %v", err)
	}
	tried := base
	tried.Attempts = OTPMaxAttempts - 1
	if err := CheckOTP(tried, pepper, code, now); err != nil {
		t.Fatalf("attempt %d should still be allowed: %v", OTPMaxAttempts, err)
	}
	tried.Attempts = OTPMaxAttempts
	if err := CheckOTP(tried, pepper, code, now); !errors.Is(err, ErrCodeTooManyTries) {
		t.Fatalf("attempt limit: got %v", err)
	}
	used := base
	used.ConsumedAt = &now
	if err := CheckOTP(used, pepper, code, now); !errors.Is(err, ErrCodeConsumed) {
		t.Fatalf("consumed: got %v", err)
	}
	// Hash is bound to the phone.
	if HashCode(pepper, phone, code) == HashCode(pepper, "+2348039999999", code) {
		t.Fatal("hash should depend on phone")
	}
}

func TestSessionToken(t *testing.T) {
	tok, hash, err := NewSessionToken()
	if err != nil {
		t.Fatal(err)
	}
	if len(tok) != 64 || hash != HashToken(tok) || hash == tok {
		t.Fatalf("bad token/hash: %q %q", tok, hash)
	}
}
