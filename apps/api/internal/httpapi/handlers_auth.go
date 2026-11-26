package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"ledjah/api/internal/account"
	"ledjah/api/internal/auth"
	"ledjah/api/internal/billing"
)

func (s *Server) handleRequestOTP(w http.ResponseWriter, r *http.Request) {
	if !s.OTPEnabled {
		writeError(w, http.StatusForbidden, "otp_disabled", "SMS codes are off; sign in with your password")
		return
	}
	var req struct {
		Phone string `json:"phone"`
	}
	if !decodeJSON(w, r, &req, maxBodyBytes) {
		return
	}
	phone, err := auth.NormalizePhone(req.Phone)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_phone", "enter a valid Nigerian mobile number")
		return
	}
	devCode, err := s.Auth.RequestOTP(r.Context(), phone)
	switch {
	case errors.Is(err, auth.ErrRateLimited):
		writeError(w, http.StatusTooManyRequests, "too_many_requests", "too many codes requested; try again later")
	case errors.Is(err, auth.ErrSMSFailed):
		writeError(w, http.StatusBadGateway, "sms_failed", "could not send the code; try again")
	case err != nil:
		s.internalError(w, r, err)
	default:
		res := map[string]any{
			"sent":                 true,
			"resend_after_seconds": int(auth.OTPResendAfter / time.Second),
		}
		if devCode != "" {
			res["dev_code"] = devCode // APP_ENV=dev only, until a real SMS provider is set up
		}
		writeJSON(w, http.StatusOK, res)
	}
}

func (s *Server) handleVerify(w http.ResponseWriter, r *http.Request) {
	if !s.OTPEnabled {
		writeError(w, http.StatusForbidden, "otp_disabled", "SMS codes are off; sign in with your password")
		return
	}
	var req struct {
		Phone string `json:"phone"`
		Code  string `json:"code"`
	}
	if !decodeJSON(w, r, &req, maxBodyBytes) {
		return
	}
	phone, err := auth.NormalizePhone(req.Phone)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_phone", "enter a valid Nigerian mobile number")
		return
	}
	token, user, err := s.Auth.Verify(r.Context(), phone, req.Code)
	if errors.Is(err, auth.ErrInvalidCode) {
		writeError(w, http.StatusBadRequest, "invalid_code", "that code is wrong or has expired")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	var business *account.Business
	if user.BusinessID != nil {
		b, err := account.GetBusiness(r.Context(), s.DB, *user.BusinessID)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		business = &b
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "user": user, "business": business})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if err := s.Auth.Logout(r.Context(), sessionFrom(r.Context()).TokenHash); err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type daysView struct {
	TrialEndsAt   time.Time `json:"trial_ends_at"`
	DaysRemaining int       `json:"days_remaining"`
	InTrial       bool      `json:"in_trial"`
	InGrace       bool      `json:"in_grace"`
	Limited       bool      `json:"limited"`
}

type meResponse struct {
	User        auth.User         `json:"user"`
	HasPassword bool              `json:"has_password"`
	Business    *account.Business `json:"business"`
	Outlet      *account.Outlet   `json:"outlet"`
	Days        *daysView         `json:"days"`
}

func (s *Server) buildMe(ctx context.Context, u auth.User) (meResponse, error) {
	me := meResponse{User: u}
	has, err := s.Auth.HasPassword(ctx, u.ID)
	if err != nil {
		return me, err
	}
	me.HasPassword = has
	if u.BusinessID == nil {
		return me, nil
	}
	b, err := account.GetBusiness(ctx, s.DB, *u.BusinessID)
	if err != nil {
		return me, err
	}
	me.Business = &b
	if u.OutletID != nil {
		o, err := account.GetOutlet(ctx, s.DB, *u.OutletID)
		if err != nil {
			return me, err
		}
		me.Outlet = &o
	}
	me.Days = newDaysView(b.Status(), s.now())
	return me, nil
}

func newDaysView(st billing.Status, now time.Time) *daysView {
	return &daysView{
		TrialEndsAt:   st.TrialEndsAt,
		DaysRemaining: st.DaysRemaining,
		InTrial:       st.InTrial(now),
		InGrace:       st.InGrace(now),
		Limited:       st.Limited(now),
	}
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	me, err := s.buildMe(r.Context(), sessionFrom(r.Context()).User)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, me)
}

func (s *Server) handleCreateBusiness(w http.ResponseWriter, r *http.Request) {
	var req account.NewBusiness
	if !decodeJSON(w, r, &req, maxBodyBytes) {
		return
	}
	if err := req.Validate(); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_business", err.Error())
		return
	}
	user := sessionFrom(r.Context()).User
	b, o, err := account.CreateBusiness(r.Context(), s.DB, user.ID, req, s.now())
	if errors.Is(err, account.ErrAlreadyHasBusiness) {
		writeError(w, http.StatusConflict, "business_exists", "you already have a business")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	user.BusinessID, user.OutletID = &b.ID, &o.ID
	writeJSON(w, http.StatusCreated, meResponse{
		User: user, Business: &b, Outlet: &o, Days: newDaysView(b.Status(), s.now()),
	})
}
