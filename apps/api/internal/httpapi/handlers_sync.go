package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/google/uuid"

	"ledjah/api/internal/account"
	"ledjah/api/internal/auth"
	"ledjah/api/internal/billing"
	"ledjah/api/internal/sync"
)

// outletScope returns the session's sync scope, or writes 409 no_business.
func outletScope(w http.ResponseWriter, u auth.User) (sync.Scope, bool) {
	if u.BusinessID == nil || u.OutletID == nil {
		writeError(w, http.StatusConflict, "no_business", "create a business first")
		return sync.Scope{}, false
	}
	return sync.Scope{UserID: u.ID, BusinessID: *u.BusinessID, OutletID: *u.OutletID}, true
}

func (s *Server) handlePush(w http.ResponseWriter, r *http.Request) {
	sc, ok := outletScope(w, sessionFrom(r.Context()).User)
	if !ok {
		return
	}
	var req sync.PushRequest
	if !decodeJSON(w, r, &req, maxPushBodyBytes) {
		return
	}
	res, err := sync.Push(r.Context(), s.DB, sc, req, s.now())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handlePull(w http.ResponseWriter, r *http.Request) {
	sc, ok := outletScope(w, sessionFrom(r.Context()).User)
	if !ok {
		return
	}
	var since int64
	if v := r.URL.Query().Get("since"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid_cursor", "since must be a non-negative integer")
			return
		}
		since = n
	}
	res, err := sync.Pull(r.Context(), s.DB, sc.OutletID, since, sync.PullLimit)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleBilling(w http.ResponseWriter, r *http.Request) {
	u := sessionFrom(r.Context()).User
	if u.BusinessID == nil {
		writeError(w, http.StatusConflict, "no_business", "create a business first")
		return
	}
	b, err := account.GetBusiness(r.Context(), s.DB, *u.BusinessID)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	acct, err := s.Payments.CreateDedicatedAccount(r.Context(), billing.BusinessRef{ID: b.ID, Name: b.Name})
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	now, st := s.now(), b.Status()
	writeJSON(w, http.StatusOK, map[string]any{
		"days_remaining": st.DaysRemaining,
		"in_trial":       st.InTrial(now),
		"trial_ends_at":  st.TrialEndsAt,
		"grace_used":     st.GraceUsed,
		"limited":        st.Limited(now),
		"account":        acct,
		"bundles":        billing.Bundles,
	})
}

func (s *Server) handlePaymentWebhook(w http.ResponseWriter, r *http.Request) {
	ev, err := s.Payments.ParseWebhook(r)
	switch {
	case errors.Is(err, billing.ErrBadSignature):
		writeError(w, http.StatusUnauthorized, "bad_signature", "webhook signature is invalid")
		return
	case err != nil:
		writeError(w, http.StatusBadRequest, "invalid_webhook", err.Error())
		return
	}
	if _, err := uuid.Parse(ev.BusinessID); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_webhook", "business_id must be a uuid")
		return
	}
	v, err := s.Payments.VerifyTransaction(r.Context(), ev.ProviderRef)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if !v.Verified {
		writeError(w, http.StatusBadRequest, "payment_not_verified", "the provider did not confirm this payment")
		return
	}
	amount := ev.AmountKobo
	if v.AmountKobo > 0 {
		amount = v.AmountKobo // trust the provider's figure over the webhook body
	}
	res, err := billing.CreditPurchase(r.Context(), s.DB, ev.BusinessID, ev.ProviderRef, amount)
	if errors.Is(err, billing.ErrUnknownBusiness) {
		writeError(w, http.StatusUnprocessableEntity, "unknown_business", "no business with that id")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if res.Duplicate {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "duplicate": true})
		return
	}
	s.Log.InfoContext(r.Context(), "days credited", "business_id", ev.BusinessID, "provider_ref", ev.ProviderRef,
		"amount_kobo", amount, "days_bought", res.DaysBought, "days_added", res.DaysAdded)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "duplicate": false,
		"days_bought": res.DaysBought, "days_added": res.DaysAdded, "days_remaining": res.DaysRemaining,
	})
}
