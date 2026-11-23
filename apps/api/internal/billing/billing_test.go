package billing

import (
	"bytes"
	"errors"
	"net/http/httptest"
	"testing"
	"time"
)

func TestDaysForAmount(t *testing.T) {
	cases := []struct {
		kobo int64
		days int
	}{
		{35000, 7},
		{150000, 30},
		{420000, 90},
		{5000, 1},    // ₦50
		{4999, 0},    // under ₦50
		{36000, 7},   // ₦360: not a bundle, floor(360/50)
		{70000, 14},  // two 7-day bundles in one transfer
		{149999, 29}, // a kobo short of the 30-day bundle
		{0, 0},
		{-100, 0},
	}
	for _, c := range cases {
		if got := DaysForAmount(c.kobo); got != c.days {
			t.Errorf("DaysForAmount(%d) = %d, want %d", c.kobo, got, c.days)
		}
	}
}

func TestApplyPurchase(t *testing.T) {
	cases := []struct{ days, grace, added, newGrace int }{
		{7, 0, 7, 0},
		{7, 1, 6, 0},
		{7, 2, 5, 0},
		{30, 2, 28, 0},
		{1, 2, 0, 1}, // ₦50 only partly repays grace
		{2, 2, 0, 0},
		{0, 2, 0, 2},
	}
	for _, c := range cases {
		added, g := ApplyPurchase(c.days, c.grace)
		if added != c.added || g != c.newGrace {
			t.Errorf("ApplyPurchase(%d, %d) = %d, %d; want %d, %d", c.days, c.grace, added, g, c.added, c.newGrace)
		}
	}
	// Bundle + grace end to end.
	added, g := ApplyPurchase(DaysForAmount(35000), 2)
	if added != 5 || g != 0 {
		t.Errorf("₦350 with 2 grace days: got %d, %d", added, g)
	}
}

func TestChargeForNewDay(t *testing.T) {
	now := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	past, future := now.Add(-time.Hour), now.Add(time.Hour)

	c, s := ChargeForNewDay(Status{TrialEndsAt: future, DaysRemaining: 3}, now)
	if c != ChargeTrial || s.DaysRemaining != 3 {
		t.Errorf("trial: %v %+v", c, s)
	}
	c, s = ChargeForNewDay(Status{TrialEndsAt: past, DaysRemaining: 3}, now)
	if c != ChargePaid || s.DaysRemaining != 2 {
		t.Errorf("paid: %v %+v", c, s)
	}
	c, s = ChargeForNewDay(Status{TrialEndsAt: past, GraceUsed: 1}, now)
	if c != ChargeGrace || s.GraceUsed != 2 {
		t.Errorf("grace: %v %+v", c, s)
	}
	c, _ = ChargeForNewDay(Status{TrialEndsAt: past, GraceUsed: 2}, now)
	if c != ChargeLimited {
		t.Errorf("limited: %v", c)
	}

	st := Status{TrialEndsAt: past, GraceUsed: 2}
	if !st.Limited(now) || !st.InGrace(now) || st.InTrial(now) {
		t.Errorf("flags wrong for %+v", st)
	}
	st = Status{TrialEndsAt: future, GraceUsed: 2}
	if st.Limited(now) || !st.InTrial(now) {
		t.Errorf("trial overrides limited: %+v", st)
	}
}

func TestVerifySignature(t *testing.T) {
	body := []byte(`{"provider_ref":"r1"}`)
	sig := Sign("s3cret", body)
	if !VerifySignature("s3cret", body, sig) {
		t.Fatal("valid signature rejected")
	}
	for name, tc := range map[string]struct {
		secret, sig string
		body        []byte
	}{
		"wrong secret":  {"other", sig, body},
		"tampered body": {"s3cret", sig, []byte(`{"provider_ref":"r2"}`)},
		"not hex":       {"s3cret", "zz", body},
		"empty sig":     {"s3cret", "", body},
		"empty secret":  {"", Sign("", body), body},
		"truncated":     {"s3cret", sig[:32], body},
	} {
		if VerifySignature(tc.secret, tc.body, tc.sig) {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestFakeProviderParseWebhook(t *testing.T) {
	p := FakeProvider{WebhookSecret: "k"}
	body := []byte(`{"provider_ref":"ref-1","business_id":"b","amount_kobo":35000,"paid_at":"2026-01-01T10:00:00Z"}`)

	r := httptest.NewRequest("POST", "/", bytes.NewReader(body))
	r.Header.Set(SignatureHeader, Sign("k", body))
	ev, err := p.ParseWebhook(r)
	if err != nil || ev.ProviderRef != "ref-1" || ev.AmountKobo != 35000 {
		t.Fatalf("got %+v, %v", ev, err)
	}

	r = httptest.NewRequest("POST", "/", bytes.NewReader(body))
	r.Header.Set(SignatureHeader, Sign("wrong", body))
	if _, err := p.ParseWebhook(r); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("want ErrBadSignature, got %v", err)
	}

	bad := []byte(`{"provider_ref":"","business_id":"b","amount_kobo":1}`)
	r = httptest.NewRequest("POST", "/", bytes.NewReader(bad))
	r.Header.Set(SignatureHeader, Sign("k", bad))
	if _, err := p.ParseWebhook(r); !errors.Is(err, ErrBadPayload) {
		t.Fatalf("want ErrBadPayload, got %v", err)
	}
}
