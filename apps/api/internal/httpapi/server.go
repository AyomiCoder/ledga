// Package httpapi is the HTTP layer: routing, middleware and handlers.
package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"ledjah/api/internal/auth"
	"ledjah/api/internal/billing"
)

type Server struct {
	DB         *pgxpool.Pool
	Auth       *auth.Service
	Payments   billing.PaymentProvider
	Log        *slog.Logger
	CORSOrigin string
	OTPEnabled bool             // SMS-code sign-in; when off, sign-up is phone + password
	Now        func() time.Time // injectable clock; defaults to time.Now
}

func (s *Server) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Handler returns the fully wrapped router.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", s.handleHealth)

	mux.HandleFunc("POST /v1/auth/otp", s.handleRequestOTP)
	mux.HandleFunc("POST /v1/auth/verify", s.handleVerify)
	mux.Handle("POST /v1/auth/logout", s.requireAuth(s.handleLogout))
	mux.HandleFunc("POST /v1/auth/login", s.handleLogin)
	mux.HandleFunc("POST /v1/auth/register", s.handleRegister)
	mux.Handle("POST /v1/auth/password", s.requireAuth(s.handleSetPassword))

	mux.Handle("GET /v1/me", s.requireAuth(s.handleMe))
	mux.Handle("POST /v1/business", s.requireAuth(s.handleCreateBusiness))
	mux.Handle("PATCH /v1/business", s.requireAuth(s.handleRenameBusiness))

	mux.Handle("POST /v1/sync/push", s.requireAuth(s.handlePush))
	mux.Handle("GET /v1/sync/pull", s.requireAuth(s.handlePull))

	mux.Handle("GET /v1/billing", s.requireAuth(s.handleBilling))
	mux.HandleFunc("POST /v1/webhooks/payments", s.handlePaymentWebhook)

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "no such endpoint")
	})

	var h http.Handler = mux
	h = cors(s.CORSOrigin, h)
	h = recoverPanics(s.Log, h)
	h = logRequests(s.Log, h)
	return h
}

func (s *Server) internalError(w http.ResponseWriter, r *http.Request, err error) {
	s.Log.ErrorContext(r.Context(), "internal error", "method", r.Method, "path", r.URL.Path, "err", err)
	writeError(w, http.StatusInternalServerError, "internal", "something went wrong")
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.DB.Ping(ctx); err != nil {
		s.Log.ErrorContext(r.Context(), "health: db ping failed", "err", err)
		writeError(w, http.StatusServiceUnavailable, "db_unavailable", "database is not reachable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
