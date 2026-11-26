package httpapi

import (
	"errors"
	"net/http"

	"ledjah/api/internal/account"
	"ledjah/api/internal/auth"
)

// handleSetPassword lets a signed-in user add or change a password, for signing in without an SMS code.
func (s *Server) handleSetPassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &req, maxBodyBytes) {
		return
	}
	err := s.Auth.SetPassword(r.Context(), sessionFrom(r.Context()).User.ID, req.Password)
	if errors.Is(err, auth.ErrWeakPassword) {
		writeError(w, http.StatusBadRequest, "weak_password", "password must be 6 to 72 characters")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleLogin signs in with phone + password. Same response as /v1/auth/verify.
func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Phone    string `json:"phone"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &req, maxBodyBytes) {
		return
	}
	phone, err := auth.NormalizePhone(req.Phone)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_phone", "enter a valid Nigerian mobile number")
		return
	}
	token, user, err := s.Auth.LoginWithPassword(r.Context(), phone, req.Password)
	switch {
	case errors.Is(err, auth.ErrTooManyLogins):
		writeError(w, http.StatusTooManyRequests, "too_many_logins", "too many wrong passwords; try again in 15 minutes or use an SMS code")
		return
	case errors.Is(err, auth.ErrInvalidPassword):
		writeError(w, http.StatusUnauthorized, "invalid_password", "wrong phone number or password")
		return
	case err != nil:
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

// handleRenameBusiness changes the business's name (shown on the book and the day book).
func (s *Server) handleRenameBusiness(w http.ResponseWriter, r *http.Request) {
	u := sessionFrom(r.Context()).User
	if u.BusinessID == nil {
		writeError(w, http.StatusConflict, "no_business", "create a business first")
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if !decodeJSON(w, r, &req, maxBodyBytes) {
		return
	}
	if _, err := account.CleanName(req.Name); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_business", err.Error())
		return
	}
	b, err := account.Rename(r.Context(), s.DB, *u.BusinessID, req.Name)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

// handleRegister creates an account with phone + password. Only while SMS codes are off;
// with SMS on, new accounts confirm their phone with a code first.
func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	if s.OTPEnabled {
		writeError(w, http.StatusForbidden, "use_otp", "sign up with an SMS code")
		return
	}
	var req struct {
		Phone    string `json:"phone"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &req, maxBodyBytes) {
		return
	}
	phone, err := auth.NormalizePhone(req.Phone)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_phone", "enter a valid Nigerian mobile number")
		return
	}
	token, user, err := s.Auth.Register(r.Context(), phone, req.Password)
	switch {
	case errors.Is(err, auth.ErrWeakPassword):
		writeError(w, http.StatusBadRequest, "weak_password", "password must be 6 to 72 characters")
		return
	case errors.Is(err, auth.ErrPhoneTaken):
		writeError(w, http.StatusConflict, "phone_taken", "this phone number already has an account; sign in instead")
		return
	case err != nil:
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "user": user, "business": nil})
}
