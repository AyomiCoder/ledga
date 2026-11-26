// Package sync implements push/pull of an outlet's days, entries and rate
// cards. The phone is the source of truth; the server stores what it is sent
// (entries are append-only) and hands back everything after a cursor.
package sync

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Day is a business day ("page") as pushed and pulled.
type Day struct {
	ID               string     `json:"id"`
	PageNo           int        `json:"page_no"`
	Date             string     `json:"date"` // YYYY-MM-DD
	OpeningCashKobo  int64      `json:"opening_cash_kobo"`
	OpeningFloatKobo int64      `json:"opening_float_kobo"`
	ClosingCashKobo  *int64     `json:"closing_cash_kobo"`
	ClosingFloatKobo *int64     `json:"closing_float_kobo"`
	ClosedAt         *time.Time `json:"closed_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
	// Pos lists the page's POS (several per stand). Empty on single-POS pages.
	Pos []DayPos `json:"pos"`
	// Pull-only fields.
	OutletID  string `json:"outlet_id,omitempty"`
	ServerSeq int64  `json:"server_seq,omitempty"`
}

// DayPos is one POS on a page. Opening/closing amounts must add up to the day's float totals.
type DayPos struct {
	ID          string  `json:"id"`
	Provider    string  `json:"provider"`
	Name        *string `json:"name"`
	OpeningKobo int64   `json:"opening_kobo"`
	ClosingKobo *int64  `json:"closing_kobo"`
}

// MaxPos is the most POS one page can list.
const MaxPos = 10

// Entry is one append-only ledger line.
type Entry struct {
	ID               string  `json:"id"`
	DayID            string  `json:"day_id"`
	Type             string  `json:"type"`
	AmountKobo       int64   `json:"amount_kobo"`
	ChargeKobo       int64   `json:"charge_kobo"`
	FeeKobo          int64   `json:"fee_kobo"`
	ChargeMethod     *string `json:"charge_method"`
	PaidWith         *string `json:"paid_with"` // transfers: how the customer gave the money (cash | swipe)
	ChargeCustom     bool    `json:"charge_custom"`
	Status           string  `json:"status"`
	LinkKind         *string `json:"link_kind"`
	LinkID           *string `json:"link_id"`
	AdjustmentReason *string `json:"adjustment_reason"`
	CashDeltaKobo    *int64  `json:"cash_delta_kobo"`
	FloatDeltaKobo   *int64  `json:"float_delta_kobo"`
	CustomerPhone    *string `json:"customer_phone"`
	Reference        *string `json:"reference"`
	Note             *string `json:"note"`
	PosID            *string `json:"pos_id"`
	// Balance updates only: what the app showed before the agent typed the real amount. Goes to the audit log.
	BalanceBeforeKobo *int64    `json:"balance_before_kobo,omitempty"`
	CreatedAt         time.Time `json:"created_at"`
	// Pull-only fields.
	OutletID   string     `json:"outlet_id,omitempty"`
	UserID     string     `json:"user_id,omitempty"`
	ServerSeq  int64      `json:"server_seq,omitempty"`
	ReceivedAt *time.Time `json:"received_at,omitempty"`
}

type Band struct {
	MinKobo    int64 `json:"min_kobo"`
	MaxKobo    int64 `json:"max_kobo"`
	ChargeKobo int64 `json:"charge_kobo"`
}

type RateCard struct {
	Kind                string    `json:"kind"`
	Bands               []Band    `json:"bands"`
	DefaultChargeMethod string    `json:"default_charge_method"`
	UpdatedAt           time.Time `json:"updated_at"`
	ServerSeq           int64     `json:"server_seq,omitempty"`
}

// Rejection explains why one pushed row was not stored.
type Rejection struct {
	ID      string `json:"id"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func reject(id, code, format string, args ...any) *Rejection {
	return &Rejection{ID: id, Code: code, Message: fmt.Sprintf(format, args...)}
}

// Rejection codes.
const (
	CodeInvalidDay      = "invalid_day"
	CodeInvalidEntry    = "invalid_entry"
	CodeInvalidRateCard = "invalid_rate_card"
	CodeUnknownDay      = "unknown_day"
	CodeDayClosed       = "day_closed"
	CodeDayConflict     = "day_conflict"
	CodeIDConflict      = "id_conflict"
	CodeLimitedMode     = "limited_mode"
)

var (
	EntryTypes = map[string]bool{
		"withdrawal": true, "transfer": true, "deposit": true, "bill": true,
		"move_to_float": true, "move_to_cash": true, "expense": true,
		"adjustment": true, "reversal": true,
	}
	EntryStatuses = map[string]bool{"done": true, "pending": true}
	LinkKinds     = map[string]bool{"settles": true, "reverses": true, "voids": true, "corrects": true}
	ChargeMethods = map[string]bool{"cash": true, "swipe": true}
	RateCardKinds = map[string]bool{"withdrawal": true, "transfer": true}
	// AdjustmentReasons must match packages/ledger on the client.
	AdjustmentReasons = map[string]bool{
		"pos_fees": true, "expense": true, "personal": true,
		"unknown": true, "extra": true, "pending_cash": true,
		"balance_update": true, // the agent corrected cash at hand or a POS balance by hand
	}
	// TransactionTypes use up a day of service; adjustment and reversal don't.
	TransactionTypes = map[string]bool{
		"withdrawal": true, "transfer": true, "deposit": true, "bill": true,
		"move_to_float": true, "move_to_cash": true, "expense": true,
	}
)

// IsBillable reports whether an entry is a "transaction" that uses up a day
// of service. Adjustments and reversals never do (and are allowed when limited).
func (e Entry) IsBillable() bool {
	return TransactionTypes[e.Type] && (e.Status == "done" || e.Status == "pending")
}

func canonicalUUID(s string) (string, error) {
	u, err := uuid.Parse(s)
	if err != nil || len(s) != 36 {
		return "", errors.New("not a uuid")
	}
	return u.String(), nil
}

func tooLong(p *string, max int) bool { return p != nil && len(*p) > max }

// blankToNil turns "" into nil so optional text is stored as NULL.
func blankToNil(p **string) {
	if *p != nil && strings.TrimSpace(**p) == "" {
		*p = nil
	}
}

// ValidateDay checks and normalises a pushed day, returning its parsed date.
func ValidateDay(d *Day) (time.Time, *Rejection) {
	id, err := canonicalUUID(d.ID)
	if err != nil {
		return time.Time{}, reject(d.ID, CodeInvalidDay, "id must be a uuid")
	}
	d.ID = id
	date, err := time.Parse(time.DateOnly, d.Date)
	if err != nil {
		return time.Time{}, reject(id, CodeInvalidDay, "date must be YYYY-MM-DD")
	}
	switch {
	case d.PageNo < 1:
		return date, reject(id, CodeInvalidDay, "page_no must be >= 1")
	case d.OpeningCashKobo < 0 || d.OpeningFloatKobo < 0:
		return date, reject(id, CodeInvalidDay, "opening amounts must be >= 0")
	case (d.ClosingCashKobo != nil && *d.ClosingCashKobo < 0) || (d.ClosingFloatKobo != nil && *d.ClosingFloatKobo < 0):
		return date, reject(id, CodeInvalidDay, "closing amounts must be >= 0")
	case d.ClosedAt != nil && (d.ClosingCashKobo == nil || d.ClosingFloatKobo == nil):
		return date, reject(id, CodeInvalidDay, "a closed day needs closing_cash_kobo and closing_float_kobo")
	case d.UpdatedAt.IsZero():
		return date, reject(id, CodeInvalidDay, "updated_at is required")
	}
	if rej := validateDayPos(d); rej != nil {
		return date, rej
	}
	return date, nil
}

func validateDayPos(d *Day) *Rejection {
	if len(d.Pos) == 0 {
		d.Pos = nil
		return nil
	}
	if len(d.Pos) > MaxPos {
		return reject(d.ID, CodeInvalidDay, "at most %d pos per day", MaxPos)
	}
	seen := map[string]bool{}
	var opening, closing int64
	allClosed := true
	for _, p := range d.Pos {
		switch {
		case p.ID == "" || len(p.ID) > 64 || seen[p.ID]:
			return reject(d.ID, CodeInvalidDay, "each pos needs a unique id (max 64 chars)")
		case p.Provider == "" || len(p.Provider) > 20 || tooLong(p.Name, 60):
			return reject(d.ID, CodeInvalidDay, "pos provider (max 20) and name (max 60) are invalid")
		case p.OpeningKobo < 0 || (p.ClosingKobo != nil && *p.ClosingKobo < 0):
			return reject(d.ID, CodeInvalidDay, "pos amounts must be >= 0")
		}
		seen[p.ID] = true
		opening += p.OpeningKobo
		if p.ClosingKobo == nil {
			allClosed = false
		} else {
			closing += *p.ClosingKobo
		}
	}
	if opening != d.OpeningFloatKobo {
		return reject(d.ID, CodeInvalidDay, "pos openings must add up to opening_float_kobo")
	}
	if allClosed && d.ClosingFloatKobo != nil && closing != *d.ClosingFloatKobo {
		return reject(d.ID, CodeInvalidDay, "pos closings must add up to closing_float_kobo")
	}
	return nil
}

// ValidateEntry checks and normalises a pushed entry. It does not touch the
// database (day existence and limited mode are checked by Push).
func ValidateEntry(e *Entry) *Rejection {
	id, err := canonicalUUID(e.ID)
	if err != nil {
		return reject(e.ID, CodeInvalidEntry, "id must be a uuid")
	}
	e.ID = id
	if e.DayID, err = canonicalUUID(e.DayID); err != nil {
		return reject(id, CodeInvalidEntry, "day_id must be a uuid")
	}
	for _, p := range []**string{&e.ChargeMethod, &e.PaidWith, &e.LinkKind, &e.LinkID, &e.AdjustmentReason, &e.CustomerPhone, &e.Reference, &e.Note, &e.PosID} {
		blankToNil(p)
	}
	switch {
	case !EntryTypes[e.Type]:
		return reject(id, CodeInvalidEntry, "unknown type %q", e.Type)
	case tooLong(e.PosID, 64):
		return reject(id, CodeInvalidEntry, "pos_id is too long (max 64)")
	case !EntryStatuses[e.Status]:
		return reject(id, CodeInvalidEntry, "status must be done or pending")
	case e.AmountKobo < 0 || e.ChargeKobo < 0 || e.FeeKobo < 0:
		return reject(id, CodeInvalidEntry, "amount_kobo, charge_kobo and fee_kobo must be >= 0")
	case e.ChargeMethod != nil && !ChargeMethods[*e.ChargeMethod]:
		return reject(id, CodeInvalidEntry, "charge_method must be cash or swipe")
	case e.PaidWith != nil && !ChargeMethods[*e.PaidWith]:
		return reject(id, CodeInvalidEntry, "paid_with must be cash or swipe")
	case e.LinkKind != nil && !LinkKinds[*e.LinkKind]:
		return reject(id, CodeInvalidEntry, "link_kind must be settles, reverses, voids or corrects")
	case e.LinkKind != nil && e.LinkID == nil:
		// link_id without link_kind is fine (adjustment/pending_cash does that).
		return reject(id, CodeInvalidEntry, "link_kind needs link_id")
	case e.Type == "reversal" && e.LinkID == nil:
		return reject(id, CodeInvalidEntry, "a reversal must link to the entry it reverses")
	case e.Type == "adjustment" && e.AdjustmentReason == nil:
		return reject(id, CodeInvalidEntry, "an adjustment needs adjustment_reason")
	case e.Type != "adjustment" && e.AdjustmentReason != nil:
		return reject(id, CodeInvalidEntry, "adjustment_reason is only for adjustments")
	case e.AdjustmentReason != nil && !AdjustmentReasons[*e.AdjustmentReason]:
		return reject(id, CodeInvalidEntry, "adjustment_reason must be one of pos_fees, expense, personal, unknown, extra, pending_cash, balance_update")
	case isBalanceUpdate(e) && (e.BalanceBeforeKobo == nil || (e.CashDeltaKobo == nil) == (e.FloatDeltaKobo == nil)):
		return reject(id, CodeInvalidEntry, "a balance update needs balance_before_kobo and exactly one of cash_delta_kobo or float_delta_kobo")
	case isBalanceUpdate(e) && *e.BalanceBeforeKobo+deref(e.CashDeltaKobo)+deref(e.FloatDeltaKobo) < 0:
		return reject(id, CodeInvalidEntry, "a balance can't be set below zero")
	case e.CreatedAt.IsZero():
		return reject(id, CodeInvalidEntry, "created_at is required")
	case tooLong(e.Note, 1000), tooLong(e.Reference, 120), tooLong(e.CustomerPhone, 32):
		return reject(id, CodeInvalidEntry, "a text field is too long")
	}
	if e.LinkID != nil {
		l, err := canonicalUUID(*e.LinkID)
		if err != nil {
			return reject(id, CodeInvalidEntry, "link_id must be a uuid")
		}
		e.LinkID = &l
	}
	return nil
}

// ValidateRateCard checks a pushed rate card. Rejections use kind as the id.
func ValidateRateCard(rc *RateCard) *Rejection {
	if !RateCardKinds[rc.Kind] {
		return reject(rc.Kind, CodeInvalidRateCard, "kind must be withdrawal or transfer")
	}
	if !ChargeMethods[rc.DefaultChargeMethod] {
		return reject(rc.Kind, CodeInvalidRateCard, "default_charge_method must be cash or swipe")
	}
	if rc.UpdatedAt.IsZero() {
		return reject(rc.Kind, CodeInvalidRateCard, "updated_at is required")
	}
	if len(rc.Bands) > 100 {
		return reject(rc.Kind, CodeInvalidRateCard, "too many bands")
	}
	if rc.Bands == nil {
		rc.Bands = []Band{}
	}
	for i, b := range rc.Bands {
		if b.MinKobo < 0 || b.ChargeKobo < 0 || b.MaxKobo < b.MinKobo {
			return reject(rc.Kind, CodeInvalidRateCard, "band %d: need 0 <= min_kobo <= max_kobo and charge_kobo >= 0", i)
		}
	}
	return nil
}

func isBalanceUpdate(e *Entry) bool {
	return e.AdjustmentReason != nil && *e.AdjustmentReason == "balance_update"
}

func deref(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}
