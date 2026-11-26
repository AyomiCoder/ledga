// Package billing owns "days" of use: trial, purchased days, grace days,
// bundle pricing and the payment provider abstraction.
package billing

import "time"

const (
	TrialLength   = 14 * 24 * time.Hour
	MaxGraceDays  = 2
	KoboPerNaira  = 100
	fallbackPrice = 50 * KoboPerNaira // ₦50 per day for non-bundle amounts
)

type Bundle struct {
	Days      int   `json:"days"`
	PriceKobo int64 `json:"price_kobo"`
}

// Bundles are the advertised prices, cheapest first.
var Bundles = []Bundle{
	{Days: 7, PriceKobo: 350 * KoboPerNaira},
	{Days: 30, PriceKobo: 1500 * KoboPerNaira},
	{Days: 90, PriceKobo: 4200 * KoboPerNaira},
}

// DaysForAmount maps a payment to days of use.
//
// Exact bundle prices get the bundle's days. Any other amount is credited at
// floor(amount / ₦50) per day.
//
// OPEN PRODUCT QUESTION: what to do with non-bundle amounts (under/over
// payments, two bundles paid in one transfer, etc). The ₦50/day fallback is a
// placeholder; change it here and nowhere else.
func DaysForAmount(amountKobo int64) int {
	if amountKobo <= 0 {
		return 0
	}
	for _, b := range Bundles {
		if amountKobo == b.PriceKobo {
			return b.Days
		}
	}
	return int(amountKobo / fallbackPrice)
}

// ApplyPurchase repays grace days first out of the days bought. It returns the
// days to add to days_remaining and the new grace_used.
func ApplyPurchase(days, graceUsed int) (daysAdded, newGraceUsed int) {
	if days >= graceUsed {
		return days - graceUsed, 0
	}
	return 0, graceUsed - days
}

// Status is a business's billing state.
type Status struct {
	TrialEndsAt   time.Time
	DaysRemaining int
	GraceUsed     int
}

func (s Status) InTrial(now time.Time) bool { return now.Before(s.TrialEndsAt) }

// InGrace: out of trial and paid days, currently running on grace days.
func (s Status) InGrace(now time.Time) bool {
	return !s.InTrial(now) && s.DaysRemaining == 0 && s.GraceUsed > 0
}

// Limited: no trial, no paid days and grace exhausted. A new calendar day
// can't be started; closing days and adjustments still sync, pulls still work.
func (s Status) Limited(now time.Time) bool {
	return !s.InTrial(now) && s.DaysRemaining == 0 && s.GraceUsed >= MaxGraceDays
}

// DayCharge says how the first transaction of a calendar day is paid for.
type DayCharge int

const (
	ChargeTrial   DayCharge = iota // free, in trial
	ChargePaid                     // one purchased day consumed
	ChargeGrace                    // one grace day consumed (repaid on next purchase)
	ChargeLimited                  // nothing left: reject
)

// ChargeForNewDay decides how a not-yet-used calendar day is paid for and
// returns the status after consumption.
func ChargeForNewDay(s Status, now time.Time) (DayCharge, Status) {
	switch {
	case s.InTrial(now):
		return ChargeTrial, s
	case s.DaysRemaining > 0:
		s.DaysRemaining--
		return ChargePaid, s
	case s.GraceUsed < MaxGraceDays:
		s.GraceUsed++
		return ChargeGrace, s
	default:
		return ChargeLimited, s
	}
}
