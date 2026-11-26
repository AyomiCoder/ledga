package httpapi

// Integration tests. They run only when TEST_DATABASE_URL points at a Postgres
// the tests may create databases on; each run uses a throwaway database that
// is dropped afterwards. `make test-integration` sets this up.

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	stdsync "sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ledjah/api/internal/auth"
	"ledjah/api/internal/billing"
	"ledjah/api/internal/db"
)

var testPool *pgxpool.Pool

func TestMain(m *testing.M) {
	os.Exit(runTests(m))
}

func runTests(m *testing.M) int {
	base := os.Getenv("TEST_DATABASE_URL")
	if base == "" {
		return m.Run() // integration tests skip themselves
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, base)
	if err != nil {
		fmt.Fprintln(os.Stderr, "connect TEST_DATABASE_URL:", err)
		return 1
	}
	defer admin.Close(ctx)

	name := fmt.Sprintf("ledjah_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		fmt.Fprintln(os.Stderr, "create test db:", err)
		return 1
	}
	defer admin.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)") //nolint:errcheck

	u, err := url.Parse(base)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	u.Path = "/" + name
	testPool, err = db.Connect(ctx, u.String())
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer testPool.Close()
	if err := db.Migrate(ctx, testPool, slog.New(slog.DiscardHandler)); err != nil {
		fmt.Fprintln(os.Stderr, "migrate:", err)
		return 1
	}
	return m.Run()
}

// ---- harness ----

const webhookSecret = "test-webhook-secret"

type captureSMS struct {
	mu   stdsync.Mutex
	last map[string]string
}

func (c *captureSMS) Send(_ context.Context, phone, msg string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.last == nil {
		c.last = map[string]string{}
	}
	f := strings.Fields(msg) // "Your Ledjah code is 123456. ..."
	c.last[phone] = strings.TrimSuffix(f[4], ".")
	return nil
}

func (c *captureSMS) code(phone string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.last[phone]
}

type env struct {
	t   *testing.T
	srv *httptest.Server
	sms *captureSMS
}

func newEnv(t *testing.T) *env { return newEnvOTP(t, true) }

func newEnvOTP(t *testing.T, otp bool) *env {
	t.Helper()
	if testPool == nil {
		t.Skip("TEST_DATABASE_URL not set; skipping integration test")
	}
	log := slog.New(slog.DiscardHandler)
	sms := &captureSMS{}
	s := &Server{
		DB:         testPool,
		Auth:       &auth.Service{DB: testPool, SMS: sms, Pepper: "test-pepper", Log: log},
		Payments:   billing.FakeProvider{WebhookSecret: webhookSecret},
		Log:        log,
		CORSOrigin: "http://localhost:5180",
		OTPEnabled: otp,
	}
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, sms: sms}
}

type resp struct {
	Status int
	Body   map[string]any
	raw    []byte
}

func (r resp) decode(t *testing.T, v any) {
	t.Helper()
	if err := json.Unmarshal(r.raw, v); err != nil {
		t.Fatalf("decode %s: %v", r.raw, err)
	}
}

func (r resp) errCode() string {
	e, _ := r.Body["error"].(map[string]any)
	s, _ := e["code"].(string)
	return s
}

func (e *env) do(method, path, token string, body any, headers ...string) resp {
	e.t.Helper()
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case []byte:
		rd = bytes.NewReader(b)
	default:
		buf, err := json.Marshal(b)
		if err != nil {
			e.t.Fatal(err)
		}
		rd = bytes.NewReader(buf)
	}
	req, err := http.NewRequest(method, e.srv.URL+path, rd)
	if err != nil {
		e.t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := resp{Status: res.StatusCode, raw: raw}
	_ = json.Unmarshal(raw, &out.Body)
	return out
}

func (e *env) must(r resp, status int) resp {
	e.t.Helper()
	if r.Status != status {
		e.t.Fatalf("want %d, got %d: %s", status, r.Status, r.raw)
	}
	return r
}

func randomPhone(t *testing.T) string {
	n, err := rand.Int(rand.Reader, big.NewInt(100_000_000))
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("0803%07d", n.Int64()%10_000_000)
}

func e164(local string) string { return "+234" + local[1:] }

// login runs otp → verify and returns the token.
func (e *env) login(phone string) string {
	e.t.Helper()
	e.must(e.do("POST", "/v1/auth/otp", "", map[string]string{"phone": phone}), 200)
	r := e.must(e.do("POST", "/v1/auth/verify", "", map[string]string{"phone": phone, "code": e.sms.code(e164(phone))}), 200)
	return r.Body["token"].(string)
}

type me struct {
	User struct {
		ID         string  `json:"id"`
		Phone      string  `json:"phone"`
		Role       string  `json:"role"`
		BusinessID *string `json:"business_id"`
		OutletID   *string `json:"outlet_id"`
	} `json:"user"`
	Business *struct {
		ID            string `json:"id"`
		DaysRemaining int    `json:"days_remaining"`
		GraceUsed     int    `json:"grace_used"`
	} `json:"business"`
	Outlet *struct {
		ID string `json:"id"`
	} `json:"outlet"`
	Days *struct {
		DaysRemaining int  `json:"days_remaining"`
		InTrial       bool `json:"in_trial"`
		InGrace       bool `json:"in_grace"`
		Limited       bool `json:"limited"`
	} `json:"days"`
}

// signup logs in a fresh user and creates their business.
func (e *env) signup() (token string, m me) {
	e.t.Helper()
	token = e.login(randomPhone(e.t))
	r := e.must(e.do("POST", "/v1/business", token, map[string]any{
		"name": "Mama Tunde POS", "provider": "moniepoint", "language": "pcm",
	}), 201)
	r.decode(e.t, &m)
	return token, m
}

func (e *env) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := testPool.Exec(context.Background(), sql, args...); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) count(sql string, args ...any) int {
	e.t.Helper()
	var n int
	if err := testPool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// endTrial puts a business out of trial with the given balance.
func (e *env) endTrial(businessID string, days, grace int) {
	e.exec(`UPDATE businesses SET trial_ends_at = now() - interval '1 day', days_remaining = $2, grace_used = $3 WHERE id = $1`,
		businessID, days, grace)
}

func dayJSON(id, date string) map[string]any {
	return map[string]any{
		"id": id, "page_no": 1, "date": date,
		"opening_cash_kobo": 5000000, "opening_float_kobo": 20000000,
		"closing_cash_kobo": nil, "closing_float_kobo": nil, "closed_at": nil,
		"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}
}

func entryJSON(id, dayID, typ string) map[string]any {
	e := map[string]any{
		"id": id, "day_id": dayID, "type": typ,
		"amount_kobo": 1000000, "charge_kobo": 10000, "fee_kobo": 0,
		"charge_method": "cash", "charge_custom": false, "status": "done",
		"link_kind": nil, "link_id": nil, "adjustment_reason": nil,
		"cash_delta_kobo": nil, "float_delta_kobo": nil,
		"customer_phone": nil, "reference": nil, "note": nil,
		"created_at": time.Now().UTC().Format(time.RFC3339Nano),
	}
	if typ == "adjustment" {
		e["amount_kobo"], e["charge_kobo"], e["charge_method"] = 0, 0, nil
		e["adjustment_reason"] = "unknown"
		e["cash_delta_kobo"] = -50000
	}
	return e
}

type pushResp struct {
	Accepted struct {
		Days      []string `json:"days"`
		Entries   []string `json:"entries"`
		RateCards int      `json:"rate_cards"`
	} `json:"accepted"`
	Rejected []struct {
		ID, Code, Message string
	} `json:"rejected"`
	Cursor int64 `json:"cursor"`
}

func (e *env) push(token string, days, entries []map[string]any, rateCards ...map[string]any) pushResp {
	e.t.Helper()
	if days == nil {
		days = []map[string]any{}
	}
	if entries == nil {
		entries = []map[string]any{}
	}
	var p pushResp
	e.must(e.do("POST", "/v1/sync/push", token, map[string]any{
		"days": days, "entries": entries, "rate_cards": rateCards,
	}), 200).decode(e.t, &p)
	return p
}

type pullResp struct {
	Days []struct {
		ID        string     `json:"id"`
		Date      string     `json:"date"`
		ClosedAt  *time.Time `json:"closed_at"`
		ServerSeq int64      `json:"server_seq"`
		Pos       []struct {
			ID          string `json:"id"`
			Provider    string `json:"provider"`
			OpeningKobo int64  `json:"opening_kobo"`
		} `json:"pos"`
	} `json:"days"`
	Entries []struct {
		ID        string  `json:"id"`
		ServerSeq int64   `json:"server_seq"`
		PosID     *string `json:"pos_id"`
	} `json:"entries"`
	RateCards []struct {
		Kind  string `json:"kind"`
		Bands []struct {
			MinKobo    int64 `json:"min_kobo"`
			MaxKobo    int64 `json:"max_kobo"`
			ChargeKobo int64 `json:"charge_kobo"`
		} `json:"bands"`
	} `json:"rate_cards"`
	Cursor int64 `json:"cursor"`
	More   bool  `json:"more"`
}

func (e *env) pull(token string, since int64) pullResp {
	e.t.Helper()
	var p pullResp
	e.must(e.do("GET", fmt.Sprintf("/v1/sync/pull?since=%d", since), token, nil), 200).decode(e.t, &p)
	return p
}

func newID() string { return uuid.NewString() }

func rejectionCodes(p pushResp) map[string]string {
	out := map[string]string{}
	for _, r := range p.Rejected {
		out[r.ID] = r.Code
	}
	return out
}

// ---- tests ----

func TestIntegrationAuthFlow(t *testing.T) {
	e := newEnv(t)
	local := randomPhone(t)
	phone := e164(local)

	e.must(e.do("POST", "/v1/auth/otp", "", map[string]string{"phone": "12345"}), 400)
	r := e.must(e.do("POST", "/v1/auth/otp", "", map[string]string{"phone": "+234 " + local[1:4] + " " + local[4:]}), 200)
	if r.Body["sent"] != true || r.Body["resend_after_seconds"] != float64(60) {
		t.Fatalf("otp response: %s", r.raw)
	}
	code := e.sms.code(phone)

	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	r = e.must(e.do("POST", "/v1/auth/verify", "", map[string]string{"phone": local, "code": wrong}), 400)
	if r.errCode() != "invalid_code" {
		t.Fatalf("wrong code: %s", r.raw)
	}

	r = e.must(e.do("POST", "/v1/auth/verify", "", map[string]string{"phone": local, "code": code}), 200)
	token := r.Body["token"].(string)
	if r.Body["business"] != nil {
		t.Fatalf("new user should have no business: %s", r.raw)
	}
	user := r.Body["user"].(map[string]any)
	if user["phone"] != phone || user["role"] != "owner" || user["business_id"] != nil {
		t.Fatalf("user: %s", r.raw)
	}
	// A code can't be used twice.
	e.must(e.do("POST", "/v1/auth/verify", "", map[string]string{"phone": local, "code": code}), 400)

	var m me
	e.must(e.do("GET", "/v1/me", token, nil), 200).decode(t, &m)
	if m.Business != nil || m.Days != nil {
		t.Fatalf("me before business: %+v", m)
	}
	e.must(e.do("GET", "/v1/me", "", nil), 401)
	e.must(e.do("GET", "/v1/me", "nope", nil), 401)

	e.must(e.do("POST", "/v1/business", token, map[string]any{"name": "x", "provider": "kuda", "language": "en"}), 400)
	r = e.must(e.do("POST", "/v1/business", token, map[string]any{
		"name": "Ayo Ventures", "provider": "other", "provider_other": "Kuda", "language": "yo",
	}), 201)
	r.decode(t, &m)
	if m.Business == nil || m.Outlet == nil || m.User.BusinessID == nil || *m.User.BusinessID != m.Business.ID ||
		m.Days == nil || !m.Days.InTrial || m.Days.Limited {
		t.Fatalf("create business: %s", r.raw)
	}
	e.must(e.do("POST", "/v1/business", token, map[string]any{"name": "Again", "provider": "opay", "language": "en"}), 409)

	var m2 me
	e.must(e.do("GET", "/v1/me", token, nil), 200).decode(t, &m2)
	if m2.Business == nil || m2.Business.ID != m.Business.ID || m2.Outlet.ID != m.Outlet.ID {
		t.Fatalf("me after business: %+v", m2)
	}

	// Logging in again returns the business.
	token2 := e.login(local)
	if token2 == token {
		t.Fatal("expected a new session token")
	}

	e.must(e.do("POST", "/v1/auth/logout", token, nil), 200)
	e.must(e.do("GET", "/v1/me", token, nil), 401)
	e.must(e.do("GET", "/v1/me", token2, nil), 200)
}

func TestIntegrationOTPRateLimitAndAttempts(t *testing.T) {
	e := newEnv(t)
	local := randomPhone(t)

	// Five wrong guesses burn the code, even if the sixth is right.
	e.must(e.do("POST", "/v1/auth/otp", "", map[string]string{"phone": local}), 200)
	code := e.sms.code(e164(local))
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	for range auth.OTPMaxAttempts {
		e.must(e.do("POST", "/v1/auth/verify", "", map[string]string{"phone": local, "code": wrong}), 400)
	}
	e.must(e.do("POST", "/v1/auth/verify", "", map[string]string{"phone": local, "code": code}), 400)

	for range auth.OTPMaxPerHour - 1 {
		e.must(e.do("POST", "/v1/auth/otp", "", map[string]string{"phone": local}), 200)
	}
	r := e.must(e.do("POST", "/v1/auth/otp", "", map[string]string{"phone": local}), 429)
	if r.errCode() != "too_many_requests" {
		t.Fatalf("rate limit: %s", r.raw)
	}
	// Expired codes are rejected.
	e.exec(`UPDATE otp_codes SET expires_at = now() - interval '1 second' WHERE phone = $1`, e164(local))
	e.must(e.do("POST", "/v1/auth/verify", "", map[string]string{"phone": local, "code": e.sms.code(e164(local))}), 400)
}

func TestIntegrationSyncPushIdempotent(t *testing.T) {
	e := newEnv(t)
	token, m := e.signup()
	dayID, e1, e2 := newID(), newID(), newID()
	days := []map[string]any{dayJSON(dayID, "2026-02-02")}
	entries := []map[string]any{entryJSON(e1, dayID, "withdrawal"), entryJSON(e2, dayID, "transfer")}
	// The client's outlet_id is ignored.
	entries[0]["outlet_id"] = newID()

	for i := range 3 {
		p := e.push(token, days, entries)
		if len(p.Rejected) != 0 || len(p.Accepted.Entries) != 2 || len(p.Accepted.Days) != 1 {
			t.Fatalf("push %d: %+v", i, p)
		}
	}
	if n := e.count(`SELECT count(*) FROM entries WHERE id = ANY($1)`, []string{e1, e2}); n != 2 {
		t.Fatalf("want 2 entries, got %d", n)
	}
	if n := e.count(`SELECT count(*) FROM entries WHERE outlet_id = $1`, m.Outlet.ID); n != 2 {
		t.Fatalf("entries not on session outlet: %d", n)
	}
	if n := e.count(`SELECT count(*) FROM business_days WHERE outlet_id = $1`, m.Outlet.ID); n != 1 {
		t.Fatalf("want 1 day, got %d", n)
	}

	// Validation and ownership.
	other, _ := e.signup()
	bad := entryJSON(newID(), dayID, "loan")
	foreign := entryJSON(newID(), dayID, "withdrawal") // dayID belongs to the first outlet
	p := e.push(other, nil, []map[string]any{bad, foreign})
	codes := rejectionCodes(p)
	if codes[bad["id"].(string)] != "invalid_entry" || codes[foreign["id"].(string)] != "unknown_day" {
		t.Fatalf("rejections: %+v", p.Rejected)
	}
	// Same entry id from another outlet can't overwrite or leak.
	p = e.push(other, []map[string]any{dayJSON(newID(), "2026-02-02")}, nil)
	if len(p.Accepted.Days) != 1 {
		t.Fatalf("other outlet same date: %+v", p)
	}
	otherDay := p.Accepted.Days[0]
	p = e.push(other, nil, []map[string]any{entryJSON(e1, otherDay, "withdrawal")})
	if rejectionCodes(p)[e1] != "id_conflict" {
		t.Fatalf("cross-outlet id: %+v", p)
	}
	// A second page on the same date (signed off, then reopened) is fine.
	p = e.push(token, []map[string]any{dayJSON(newID(), "2026-02-02")}, nil)
	if len(p.Rejected) != 0 || len(p.Accepted.Days) != 1 {
		t.Fatalf("second page same date: %+v", p)
	}
	// Users without a business can't sync.
	r := e.must(e.do("POST", "/v1/sync/push", e.login(randomPhone(t)), map[string]any{}), 409)
	if r.errCode() != "no_business" {
		t.Fatalf("no business: %s", r.raw)
	}
}

func TestIntegrationPushThenPull(t *testing.T) {
	e := newEnv(t)
	token, _ := e.signup()
	dayID := newID()
	rc := map[string]any{
		"kind": "withdrawal", "default_charge_method": "cash",
		"bands":      []map[string]any{{"min_kobo": 0, "max_kobo": 500000, "charge_kobo": 10000}},
		"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}
	p := e.push(token, []map[string]any{dayJSON(dayID, "2026-03-01")},
		[]map[string]any{entryJSON(newID(), dayID, "withdrawal"), entryJSON(newID(), dayID, "deposit")}, rc)
	if len(p.Rejected) != 0 || p.Accepted.RateCards != 1 || p.Cursor == 0 {
		t.Fatalf("push: %+v", p)
	}

	all := e.pull(token, 0)
	if len(all.Days) != 1 || len(all.Entries) != 2 || len(all.RateCards) != 1 || all.More {
		t.Fatalf("pull: %+v", all)
	}
	if all.Days[0].Date != "2026-03-01" || len(all.RateCards[0].Bands) != 1 || all.RateCards[0].Bands[0].ChargeKobo != 10000 {
		t.Fatalf("pull contents: %+v", all)
	}
	if all.Cursor != p.Cursor {
		t.Fatalf("pull cursor %d != push cursor %d", all.Cursor, p.Cursor)
	}
	if empty := e.pull(token, all.Cursor); len(empty.Days)+len(empty.Entries)+len(empty.RateCards) != 0 || empty.Cursor != all.Cursor {
		t.Fatalf("pull after cursor: %+v", empty)
	}

	// New rows advance the cursor and only they come back.
	newEntry := newID()
	e.push(token, nil, []map[string]any{entryJSON(newEntry, dayID, "bill")})
	next := e.pull(token, all.Cursor)
	if len(next.Entries) != 1 || next.Entries[0].ID != newEntry || len(next.Days) != 0 || next.Cursor <= all.Cursor {
		t.Fatalf("incremental pull: %+v", next)
	}

	// Stale rate card (older updated_at) is ignored.
	rc["updated_at"] = time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)
	rc["bands"] = []map[string]any{}
	e.push(token, nil, nil, rc)
	if again := e.pull(token, next.Cursor); len(again.RateCards) != 0 {
		t.Fatalf("stale rate card applied: %+v", again)
	}

	e.must(e.do("GET", "/v1/sync/pull?since=abc", token, nil), 400)
}

func TestIntegrationClosedDayCannotReopen(t *testing.T) {
	e := newEnv(t)
	token, _ := e.signup()
	dayID := newID()
	open := dayJSON(dayID, "2026-04-01")
	e.push(token, []map[string]any{open}, nil)

	// Editing an open day with a newer updated_at applies.
	edited := dayJSON(dayID, "2026-04-01")
	edited["opening_cash_kobo"] = 7000000
	e.push(token, []map[string]any{edited}, nil)
	if n := e.count(`SELECT opening_cash_kobo FROM business_days WHERE id = $1`, dayID); n != 7000000 {
		t.Fatalf("open edit not applied: %d", n)
	}

	closed := dayJSON(dayID, "2026-04-01")
	closed["opening_cash_kobo"] = 7000000
	closed["closing_cash_kobo"], closed["closing_float_kobo"] = 4000000, 21000000
	closed["closed_at"] = time.Now().UTC().Format(time.RFC3339Nano)
	if p := e.push(token, []map[string]any{closed}, nil); len(p.Rejected) != 0 {
		t.Fatalf("close: %+v", p)
	}
	// Resending the same close is fine.
	if p := e.push(token, []map[string]any{closed}, nil); len(p.Rejected) != 0 || len(p.Accepted.Days) != 1 {
		t.Fatalf("re-close: %+v", p)
	}

	reopen := dayJSON(dayID, "2026-04-01")
	reopen["updated_at"] = time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)
	reopen["opening_cash_kobo"] = 1
	p := e.push(token, []map[string]any{reopen}, nil)
	if len(p.Rejected) != 1 || p.Rejected[0].Code != "day_closed" {
		t.Fatalf("reopen should be rejected: %+v", p)
	}
	var closedAt *time.Time
	var opening int64
	if err := testPool.QueryRow(context.Background(), `SELECT closed_at, opening_cash_kobo FROM business_days WHERE id = $1`, dayID).
		Scan(&closedAt, &opening); err != nil {
		t.Fatal(err)
	}
	if closedAt == nil || opening != 7000000 {
		t.Fatalf("closed day changed: closed_at=%v opening=%d", closedAt, opening)
	}
	// Corrections still land as new entries on the closed day.
	if p := e.push(token, nil, []map[string]any{entryJSON(newID(), dayID, "adjustment")}); len(p.Rejected) != 0 {
		t.Fatalf("adjustment on closed day: %+v", p)
	}
}

func (e *env) webhook(body map[string]any, secret string) resp {
	e.t.Helper()
	raw, _ := json.Marshal(body)
	return e.do("POST", "/v1/webhooks/payments", "", raw, billing.SignatureHeader, billing.Sign(secret, raw))
}

func TestIntegrationWebhookCreditsOnce(t *testing.T) {
	e := newEnv(t)
	token, m := e.signup()
	e.endTrial(m.Business.ID, 0, 1)

	body := map[string]any{
		"provider_ref": "ref-" + newID(), "business_id": m.Business.ID,
		"amount_kobo": 35000, "paid_at": time.Now().UTC().Format(time.RFC3339),
	}
	e.must(e.webhook(body, "wrong-secret"), 401)

	r := e.must(e.webhook(body, webhookSecret), 200)
	if r.Body["duplicate"] != false || r.Body["days_added"] != float64(6) {
		t.Fatalf("first webhook: %s", r.raw)
	}
	r = e.must(e.webhook(body, webhookSecret), 200)
	if r.Body["duplicate"] != true {
		t.Fatalf("second webhook: %s", r.raw)
	}

	var b struct {
		DaysRemaining int  `json:"days_remaining"`
		GraceUsed     int  `json:"grace_used"`
		InTrial       bool `json:"in_trial"`
		Account       struct{ Number string }
		Bundles       []billing.Bundle
	}
	e.must(e.do("GET", "/v1/billing", token, nil), 200).decode(t, &b)
	if b.DaysRemaining != 6 || b.GraceUsed != 0 || b.InTrial || len(b.Bundles) != 3 || len(b.Account.Number) != 10 {
		t.Fatalf("billing after purchase: %+v", b)
	}
	if n := e.count(`SELECT count(*) FROM day_purchases WHERE business_id = $1`, m.Business.ID); n != 1 {
		t.Fatalf("want 1 purchase, got %d", n)
	}

	body["provider_ref"], body["business_id"] = "ref-"+newID(), newID()
	e.must(e.webhook(body, webhookSecret), 422)
}

func TestIntegrationDayUsageOncePerDay(t *testing.T) {
	e := newEnv(t)
	token, m := e.signup()
	biz := m.Business.ID

	// In trial: usage is recorded, nothing is charged.
	d0 := newID()
	e.push(token, []map[string]any{dayJSON(d0, "2026-05-01")}, []map[string]any{entryJSON(newID(), d0, "withdrawal")})
	if n := e.count(`SELECT days_remaining FROM businesses WHERE id = $1`, biz); n != 0 {
		t.Fatalf("trial charged: %d", n)
	}

	e.endTrial(biz, 3, 0)
	d1, d2, d3 := newID(), newID(), newID()
	e.push(token, []map[string]any{dayJSON(d1, "2026-05-02")},
		[]map[string]any{entryJSON(newID(), d1, "withdrawal"), entryJSON(newID(), d1, "transfer")})
	e.push(token, nil, []map[string]any{entryJSON(newID(), d1, "deposit")}) // same day, later push
	if n := e.count(`SELECT days_remaining FROM businesses WHERE id = $1`, biz); n != 2 {
		t.Fatalf("after day 1: days_remaining=%d, want 2", n)
	}
	e.push(token, []map[string]any{dayJSON(d2, "2026-05-03")}, []map[string]any{entryJSON(newID(), d2, "bill")})
	if n := e.count(`SELECT days_remaining FROM businesses WHERE id = $1`, biz); n != 1 {
		t.Fatalf("after day 2: days_remaining=%d, want 1", n)
	}
	// Adjustments and reversals don't use a day.
	adj := entryJSON(newID(), d3, "adjustment")
	e.push(token, []map[string]any{dayJSON(d3, "2026-05-04")}, []map[string]any{adj})
	if n := e.count(`SELECT days_remaining FROM businesses WHERE id = $1`, biz); n != 1 {
		t.Fatalf("adjustment charged: days_remaining=%d", n)
	}
	if n := e.count(`SELECT count(*) FROM day_usage WHERE business_id = $1`, biz); n != 3 {
		t.Fatalf("day_usage rows: %d, want 3", n)
	}
}

func TestIntegrationLimitedMode(t *testing.T) {
	e := newEnv(t)
	token, m := e.signup()
	biz := m.Business.ID
	e.endTrial(biz, 0, 0)

	d1, d2, d3 := newID(), newID(), newID()
	// Two grace days.
	p := e.push(token, []map[string]any{dayJSON(d1, "2026-06-01")}, []map[string]any{entryJSON(newID(), d1, "withdrawal")})
	if len(p.Rejected) != 0 {
		t.Fatalf("grace day 1: %+v", p)
	}
	p = e.push(token, []map[string]any{dayJSON(d2, "2026-06-02")}, []map[string]any{entryJSON(newID(), d2, "withdrawal")})
	if len(p.Rejected) != 0 {
		t.Fatalf("grace day 2: %+v", p)
	}
	var mm me
	e.must(e.do("GET", "/v1/me", token, nil), 200).decode(t, &mm)
	if !mm.Days.Limited || !mm.Days.InGrace || mm.Business.GraceUsed != 2 {
		t.Fatalf("me after grace: %+v", mm.Days)
	}
	// The day already paid for (by grace) keeps working.
	if p := e.push(token, nil, []map[string]any{entryJSON(newID(), d2, "transfer")}); len(p.Rejected) != 0 {
		t.Fatalf("same grace day: %+v", p)
	}

	// A new day: transactions rejected; adjustments and closing accepted.
	tx := entryJSON(newID(), d3, "withdrawal")
	adj := entryJSON(newID(), d3, "adjustment")
	p = e.push(token, []map[string]any{dayJSON(d3, "2026-06-03")}, []map[string]any{tx, adj})
	codes := rejectionCodes(p)
	if codes[tx["id"].(string)] != "limited_mode" || len(p.Rejected) != 1 || len(p.Accepted.Entries) != 1 || len(p.Accepted.Days) != 1 {
		t.Fatalf("limited push: %+v", p)
	}
	closeD2 := dayJSON(d2, "2026-06-02")
	closeD2["closing_cash_kobo"], closeD2["closing_float_kobo"] = 100, 200
	closeD2["closed_at"] = time.Now().UTC().Format(time.RFC3339Nano)
	if p := e.push(token, []map[string]any{closeD2}, nil); len(p.Rejected) != 0 {
		t.Fatalf("closing while limited: %+v", p)
	}
	if pl := e.pull(token, 0); len(pl.Entries) != 4 || len(pl.Days) != 3 {
		t.Fatalf("pull while limited: %d entries %d days", len(pl.Entries), len(pl.Days))
	}

	// Paying repays grace and unlocks the new day.
	e.must(e.webhook(map[string]any{
		"provider_ref": "ref-" + newID(), "business_id": biz, "amount_kobo": 150000,
		"paid_at": time.Now().UTC().Format(time.RFC3339),
	}, webhookSecret), 200)
	if p := e.push(token, nil, []map[string]any{tx}); len(p.Rejected) != 0 {
		t.Fatalf("after purchase: %+v", p)
	}
	if n := e.count(`SELECT days_remaining FROM businesses WHERE id = $1`, biz); n != 27 {
		t.Fatalf("30 days - 2 grace - 1 used = 27, got %d", n)
	}
}

func TestIntegrationHealthAndCORS(t *testing.T) {
	e := newEnv(t)
	r := e.must(e.do("GET", "/healthz", "", nil), 200)
	if r.Body["ok"] != true {
		t.Fatalf("healthz: %s", r.raw)
	}
	req, _ := http.NewRequest("OPTIONS", e.srv.URL+"/v1/sync/push", nil)
	req.Header.Set("Origin", "http://localhost:5180")
	req.Header.Set("Access-Control-Request-Method", "POST")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 204 || res.Header.Get("Access-Control-Allow-Origin") != "http://localhost:5180" ||
		!strings.Contains(res.Header.Get("Access-Control-Allow-Headers"), "Authorization") {
		t.Fatalf("preflight: %d %v", res.StatusCode, res.Header)
	}
	if r := e.must(e.do("GET", "/nope", "", nil), 404); r.errCode() != "not_found" {
		t.Fatalf("404 shape: %s", r.raw)
	}
}

func TestIntegrationSeveralPos(t *testing.T) {
	e := newEnv(t)
	token, _ := e.signup()
	dayID, entryID := newID(), newID()
	day := dayJSON(dayID, "2026-04-01")
	day["pos"] = []map[string]any{
		{"id": "mp", "provider": "moniepoint", "name": nil, "opening_kobo": 15000000, "closing_kobo": nil},
		{"id": "op", "provider": "opay", "name": nil, "opening_kobo": 5000000, "closing_kobo": nil},
	}
	entry := entryJSON(entryID, dayID, "withdrawal")
	entry["pos_id"] = "op"
	if p := e.push(token, []map[string]any{day}, []map[string]any{entry}); len(p.Rejected) != 0 {
		t.Fatalf("rejected: %+v", p.Rejected)
	}
	got := e.pull(token, 0)
	if len(got.Days) != 1 || len(got.Days[0].Pos) != 2 || got.Days[0].Pos[1].ID != "op" || got.Days[0].Pos[0].OpeningKobo != 15000000 {
		t.Fatalf("pos not round-tripped: %+v", got.Days)
	}
	if len(got.Entries) != 1 || got.Entries[0].PosID == nil || *got.Entries[0].PosID != "op" {
		t.Fatalf("pos_id not round-tripped: %+v", got.Entries)
	}

	// The split has to add up to the day's POS total.
	bad := dayJSON(newID(), "2026-04-02")
	bad["pos"] = []map[string]any{{"id": "mp", "provider": "moniepoint", "opening_kobo": 1, "closing_kobo": nil}}
	if p := e.push(token, []map[string]any{bad}, nil); rejectionCodes(p)[bad["id"].(string)] != "invalid_day" {
		t.Fatalf("want invalid_day, got %+v", p.Rejected)
	}
}

func TestIntegrationPasswordAndRename(t *testing.T) {
	e := newEnv(t)
	phone := randomPhone(t)
	token := e.login(phone)
	e.must(e.do("POST", "/v1/business", token, map[string]any{"name": "My POS", "provider": "opay", "language": "en"}), 201)

	var before struct {
		HasPassword bool `json:"has_password"`
	}
	e.must(e.do("GET", "/v1/me", token, nil), 200).decode(t, &before)
	if before.HasPassword {
		t.Fatal("new user should have no password")
	}
	if r := e.do("POST", "/v1/auth/password", token, map[string]string{"password": "123"}); r.Status != 400 || r.errCode() != "weak_password" {
		t.Fatalf("short password: %d %s", r.Status, r.errCode())
	}
	e.must(e.do("POST", "/v1/auth/password", token, map[string]string{"password": "market123"}), 200)

	// Sign in with the password, in any phone format.
	r := e.must(e.do("POST", "/v1/auth/login", "", map[string]string{"phone": e164(phone), "password": "market123"}), 200)
	pwToken := r.Body["token"].(string)
	if r.Body["business"] == nil {
		t.Fatal("login should return the business")
	}

	// Rename the business with the new session.
	var b struct {
		Name string `json:"name"`
	}
	e.must(e.do("PATCH", "/v1/business", pwToken, map[string]string{"name": "  Chinedu Ventures  "}), 200).decode(t, &b)
	if b.Name != "Chinedu Ventures" {
		t.Fatalf("name = %q", b.Name)
	}
	if r := e.do("PATCH", "/v1/business", pwToken, map[string]string{"name": " "}); r.Status != 400 {
		t.Fatalf("blank name: %d", r.Status)
	}

	// Wrong passwords: the same error as an unknown phone, then a pause after 5.
	if r := e.do("POST", "/v1/auth/login", "", map[string]string{"phone": randomPhone(t), "password": "market123"}); r.errCode() != "invalid_password" {
		t.Fatalf("unknown phone: %s", r.errCode())
	}
	for i := 0; i < 5; i++ {
		if r := e.do("POST", "/v1/auth/login", "", map[string]string{"phone": phone, "password": "wrong-one"}); r.errCode() != "invalid_password" {
			t.Fatalf("attempt %d: %s", i, r.errCode())
		}
	}
	if r := e.do("POST", "/v1/auth/login", "", map[string]string{"phone": phone, "password": "market123"}); r.Status != 429 {
		t.Fatalf("after 5 failures want 429, got %d", r.Status)
	}
}

func TestIntegrationRegisterWithoutSMS(t *testing.T) {
	e := newEnvOTP(t, false)
	phone := "+2348031110001"

	if r := e.do("POST", "/v1/auth/otp", "", map[string]string{"phone": phone}); r.Status != 403 || r.errCode() != "otp_disabled" {
		t.Fatalf("otp with SMS off: %d %s", r.Status, r.raw)
	}
	if r := e.do("POST", "/v1/auth/register", "", map[string]string{"phone": phone, "password": "123"}); r.errCode() != "weak_password" {
		t.Fatalf("short password: %d %s", r.Status, r.raw)
	}
	r := e.do("POST", "/v1/auth/register", "", map[string]string{"phone": "0803 111 0001", "password": "secret1"})
	if r.Status != 200 {
		t.Fatalf("register: %d %s", r.Status, r.raw)
	}
	tok, _ := r.Body["token"].(string)
	if me := e.do("GET", "/v1/me", tok, nil); me.Status != 200 || me.Body["has_password"] != true {
		t.Fatalf("me after register: %d %s", me.Status, me.raw)
	}
	// The same number can't be registered again, even with another password.
	if r := e.do("POST", "/v1/auth/register", "", map[string]string{"phone": phone, "password": "other-pass"}); r.Status != 409 || r.errCode() != "phone_taken" {
		t.Fatalf("second register: %d %s", r.Status, r.raw)
	}
	if r := e.do("POST", "/v1/auth/login", "", map[string]string{"phone": phone, "password": "secret1"}); r.Status != 200 {
		t.Fatalf("login: %d %s", r.Status, r.raw)
	}

	// With SMS on, sign-up goes through a code instead.
	if r := newEnvOTP(t, true).do("POST", "/v1/auth/register", "", map[string]string{"phone": "+2348031110002", "password": "secret1"}); r.errCode() != "use_otp" {
		t.Fatalf("register with SMS on: %d %s", r.Status, r.raw)
	}
}

func TestIntegrationBalanceUpdateAudit(t *testing.T) {
	e := newEnv(t)
	token, _ := e.signup()
	dayID, upID := newID(), newID()
	day := dayJSON(dayID, "2026-04-03")
	up := entryJSON(upID, dayID, "adjustment")
	up["amount_kobo"], up["charge_kobo"] = 1500000, 0
	up["adjustment_reason"] = "balance_update"
	up["cash_delta_kobo"], up["float_delta_kobo"] = nil, 1500000
	up["pos_id"] = "main"
	up["balance_before_kobo"] = 1000000
	if p := e.push(token, []map[string]any{day}, []map[string]any{up}); len(p.Rejected) != 0 {
		t.Fatalf("rejected: %+v", p.Rejected)
	}
	var account string
	var before, after int64
	if err := testPool.QueryRow(context.Background(),
		`SELECT account, before_kobo, after_kobo FROM audit_log WHERE entry_id = $1 AND action = 'balance_update'`, upID).
		Scan(&account, &before, &after); err != nil {
		t.Fatalf("audit row: %v", err)
	}
	if account != "main" || before != 1000000 || after != 2500000 {
		t.Fatalf("audit = %s %d→%d", account, before, after)
	}
	// Resending doesn't log twice.
	e.push(token, nil, []map[string]any{up})
	var n int
	_ = testPool.QueryRow(context.Background(), `SELECT count(*) FROM audit_log WHERE entry_id = $1`, upID).Scan(&n)
	if n != 1 {
		t.Fatalf("audit rows after resend = %d", n)
	}

	// Below zero, or missing what it was before, is refused.
	neg := entryJSON(newID(), dayID, "adjustment")
	neg["adjustment_reason"], neg["cash_delta_kobo"], neg["balance_before_kobo"] = "balance_update", -500, 100
	noBefore := entryJSON(newID(), dayID, "adjustment")
	noBefore["adjustment_reason"], noBefore["cash_delta_kobo"] = "balance_update", 500
	p := e.push(token, nil, []map[string]any{neg, noBefore})
	if c := rejectionCodes(p); c[neg["id"].(string)] != "invalid_entry" || c[noBefore["id"].(string)] != "invalid_entry" {
		t.Fatalf("want both refused, got %+v", p.Rejected)
	}
}
