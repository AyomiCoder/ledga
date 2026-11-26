package httpapi

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ledjah/api/internal/billing"
)

// No-database handler tests: paths that fail before touching Postgres.

func noDBServer() http.Handler {
	s := &Server{
		Payments:   billing.FakeProvider{WebhookSecret: "k"},
		Log:        slog.New(slog.DiscardHandler),
		CORSOrigin: "http://localhost:5180",
		OTPEnabled: true,
	}
	return s.Handler()
}

func TestWebhookRejectsBadSignature(t *testing.T) {
	body := `{"provider_ref":"r","business_id":"6f9619ff-8b86-d011-b42d-00cf4fc964ff","amount_kobo":35000}`
	for name, sig := range map[string]string{
		"missing": "",
		"wrong":   billing.Sign("other", []byte(body)),
	} {
		req := httptest.NewRequest("POST", "/v1/webhooks/payments", strings.NewReader(body))
		if sig != "" {
			req.Header.Set(billing.SignatureHeader, sig)
		}
		rec := httptest.NewRecorder()
		noDBServer().ServeHTTP(rec, req)
		if rec.Code != 401 || !strings.Contains(rec.Body.String(), `"bad_signature"`) {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
}

func TestAuthEndpointsValidateInput(t *testing.T) {
	cases := []struct{ path, body, code string }{
		{"/v1/auth/otp", `{"phone":"0603"}`, "invalid_phone"},
		{"/v1/auth/otp", `not json`, "invalid_json"},
		{"/v1/auth/otp", ``, "invalid_json"},
		{"/v1/auth/verify", `{"phone":"+1 415 555 0100","code":"123456"}`, "invalid_phone"},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		noDBServer().ServeHTTP(rec, httptest.NewRequest("POST", c.path, strings.NewReader(c.body)))
		if rec.Code != 400 || !strings.Contains(rec.Body.String(), `"code":"`+c.code+`"`) {
			t.Errorf("%s %q: %d %s", c.path, c.body, rec.Code, rec.Body)
		}
	}
}

func TestProtectedRoutesNeedToken(t *testing.T) {
	for _, p := range []string{"GET /v1/me", "GET /v1/sync/pull", "POST /v1/sync/push", "GET /v1/billing", "POST /v1/business"} {
		method, path, _ := strings.Cut(p, " ")
		rec := httptest.NewRecorder()
		noDBServer().ServeHTTP(rec, httptest.NewRequest(method, path, nil))
		if rec.Code != 401 {
			t.Errorf("%s: %d", p, rec.Code)
		}
	}
}

func TestBodyLimit(t *testing.T) {
	big := `{"phone":"` + strings.Repeat("1", maxBodyBytes) + `"}`
	rec := httptest.NewRecorder()
	noDBServer().ServeHTTP(rec, httptest.NewRequest("POST", "/v1/auth/otp", strings.NewReader(big)))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
}
