package sync

import (
	"strings"
	"testing"
	"time"
)

func ptr[T any](v T) *T { return &v }

func validEntry() Entry {
	return Entry{
		ID:         "6F9619FF-8B86-D011-B42D-00CF4FC964FF",
		DayID:      "7c9e6679-7425-40de-944b-e07fc1f90ae7",
		Type:       "withdrawal",
		AmountKobo: 1000000,
		ChargeKobo: 10000,
		Status:     "done",
		CreatedAt:  time.Date(2026, 1, 1, 9, 0, 0, 0, time.UTC),
	}
}

func TestValidateEntry(t *testing.T) {
	e := validEntry()
	if rej := ValidateEntry(&e); rej != nil {
		t.Fatalf("valid entry rejected: %+v", rej)
	}
	if e.ID != "6f9619ff-8b86-d011-b42d-00cf4fc964ff" {
		t.Errorf("id not canonicalised: %s", e.ID)
	}

	cases := map[string]func(*Entry){
		"bad id":                 func(e *Entry) { e.ID = "nope" },
		"bad day id":             func(e *Entry) { e.DayID = "" },
		"bad type":               func(e *Entry) { e.Type = "loan" },
		"bad status":             func(e *Entry) { e.Status = "failed" },
		"negative amount":        func(e *Entry) { e.AmountKobo = -1 },
		"negative charge":        func(e *Entry) { e.ChargeKobo = -1 },
		"negative fee":           func(e *Entry) { e.FeeKobo = -1 },
		"bad charge method":      func(e *Entry) { e.ChargeMethod = ptr("card") },
		"bad link kind":          func(e *Entry) { e.LinkKind = ptr("undoes"); e.LinkID = ptr(validEntry().DayID) },
		"link kind without id":   func(e *Entry) { e.LinkKind = ptr("settles") },
		"bad link id":            func(e *Entry) { e.LinkKind = ptr("settles"); e.LinkID = ptr("x") },
		"reversal without link":  func(e *Entry) { e.Type = "reversal" },
		"adjustment no reason":   func(e *Entry) { e.Type = "adjustment" },
		"adjustment bad reason":  func(e *Entry) { e.Type = "adjustment"; e.AdjustmentReason = ptr("because") },
		"reason on non-adjust":   func(e *Entry) { e.AdjustmentReason = ptr("expense") },
		"missing created_at":     func(e *Entry) { e.CreatedAt = time.Time{} },
		"note too long":          func(e *Entry) { e.Note = ptr(strings.Repeat("x", 1001)) },
		"blank reason is absent": func(e *Entry) { e.Type = "adjustment"; e.AdjustmentReason = ptr("  ") },
	}
	for name, mutate := range cases {
		e := validEntry()
		mutate(&e)
		rej := ValidateEntry(&e)
		if rej == nil {
			t.Errorf("%s: accepted", name)
			continue
		}
		if rej.Code != CodeInvalidEntry {
			t.Errorf("%s: code %s", name, rej.Code)
		}
	}

	ok := map[string]func(*Entry){
		"signed deltas": func(e *Entry) {
			e.Type, e.AdjustmentReason = "adjustment", ptr("pos_fees")
			e.CashDeltaKobo, e.FloatDeltaKobo = ptr(int64(-5000)), ptr(int64(5000))
		},
		"pending_cash adjustment with link_id only": func(e *Entry) {
			e.Type, e.AdjustmentReason = "adjustment", ptr("pending_cash")
			e.LinkID = ptr(validEntry().DayID)
		},
		"reversal": func(e *Entry) {
			e.Type, e.LinkKind, e.LinkID = "reversal", ptr("reverses"), ptr(validEntry().DayID)
		},
		"pending swipe": func(e *Entry) { e.Status, e.ChargeMethod = "pending", ptr("swipe") },
		"blank optional": func(e *Entry) {
			e.Note, e.Reference, e.ChargeMethod = ptr(""), ptr(" "), ptr("")
		},
	}
	for name, mutate := range ok {
		e := validEntry()
		mutate(&e)
		if rej := ValidateEntry(&e); rej != nil {
			t.Errorf("%s: rejected: %+v", name, rej)
		}
	}
}

func TestIsBillable(t *testing.T) {
	for typ := range EntryTypes {
		e := Entry{Type: typ, Status: "done"}
		want := typ != "adjustment" && typ != "reversal"
		if e.IsBillable() != want {
			t.Errorf("%s: billable=%v", typ, e.IsBillable())
		}
	}
	if !(Entry{Type: "transfer", Status: "pending"}).IsBillable() {
		t.Error("pending transfer should be billable")
	}
}

func TestValidateDay(t *testing.T) {
	good := func() Day {
		return Day{ID: "7c9e6679-7425-40de-944b-e07fc1f90ae7", PageNo: 1, Date: "2026-01-02",
			OpeningCashKobo: 100, UpdatedAt: time.Now()}
	}
	d := good()
	if _, rej := ValidateDay(&d); rej != nil {
		t.Fatalf("valid day rejected: %+v", rej)
	}
	bad := map[string]func(*Day){
		"bad date":         func(d *Day) { d.Date = "02/01/2026" },
		"page 0":           func(d *Day) { d.PageNo = 0 },
		"negative opening": func(d *Day) { d.OpeningFloatKobo = -1 },
		"closed no values": func(d *Day) { now := time.Now(); d.ClosedAt = &now },
		"no updated_at":    func(d *Day) { d.UpdatedAt = time.Time{} },
	}
	for name, m := range bad {
		d := good()
		m(&d)
		if _, rej := ValidateDay(&d); rej == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestValidateRateCard(t *testing.T) {
	rc := RateCard{Kind: "withdrawal", DefaultChargeMethod: "cash", UpdatedAt: time.Now(),
		Bands: []Band{{0, 500000, 10000}, {500001, 1000000, 20000}}}
	if rej := ValidateRateCard(&rc); rej != nil {
		t.Fatalf("rejected: %+v", rej)
	}
	rc.Bands = []Band{{100, 50, 0}}
	if ValidateRateCard(&rc) == nil {
		t.Fatal("min > max accepted")
	}
	rc = RateCard{Kind: "deposit", DefaultChargeMethod: "cash", UpdatedAt: time.Now()}
	if ValidateRateCard(&rc) == nil {
		t.Fatal("bad kind accepted")
	}
}

func TestApplyCap(t *testing.T) {
	// Not capped: cursor is the max seq seen.
	r := PullResult{Days: []Day{{ServerSeq: 3}}, Entries: []Entry{{ServerSeq: 5}, {ServerSeq: 9}}}
	r.applyCap(2, 10)
	if r.More || r.Cursor != 9 {
		t.Fatalf("uncapped: %+v", r)
	}
	// Nothing new: cursor stays at since.
	r = PullResult{}
	r.applyCap(42, 10)
	if r.Cursor != 42 || r.More {
		t.Fatalf("empty: %+v", r)
	}
	// Entries capped at 2 (seq 4): days beyond 4 are held back.
	r = PullResult{
		Days:    []Day{{ServerSeq: 1}, {ServerSeq: 6}},
		Entries: []Entry{{ServerSeq: 2}, {ServerSeq: 4}, {ServerSeq: 5}},
	}
	r.applyCap(0, 2)
	if !r.More || r.Cursor != 4 || len(r.Entries) != 2 || len(r.Days) != 1 {
		t.Fatalf("capped: %+v", r)
	}
}
