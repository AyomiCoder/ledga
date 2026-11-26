import type { Day, DayPos, Effect, Entry, Kobo } from './types';

const NONE: Effect = { cash: 0, float: 0, profit: 0 };

/**
 * How one entry changes expected cash, expected POS balance (float) and profit.
 * This is the PRD's balance table, row for row. Pending entries change nothing until settled.
 */
export function effectOf(e: Entry): Effect {
  if (e.status === 'pending') return NONE;
  const { amount: a, charge: c, fee: f } = e;
  switch (e.type) {
    case 'withdrawal':
      return e.chargeMethod === 'swipe'
        ? { cash: -a, float: a + c - f, profit: c - f }
        : { cash: -a + c, float: a - f, profit: c - f };
    case 'transfer': {
      // You send A from the POS. The money and the charge each came as cash or into the POS.
      const moneyInCash = e.paidWith !== 'swipe';
      const chargeInCash = e.chargeMethod !== 'swipe';
      return {
        cash: (moneyInCash ? a : 0) + (chargeInCash ? c : 0),
        float: -a + (moneyInCash ? 0 : a) + (chargeInCash ? 0 : c) - f,
        profit: c - f,
      };
    }
    case 'deposit':
    case 'bill':
      return { cash: a + c, float: -a - f, profit: c - f };
    case 'move_to_float':
      return { cash: -a, float: a - f, profit: -f };
    case 'move_to_cash':
      return { cash: a, float: -a - f, profit: -f };
    case 'expense':
      return { cash: -a, float: 0, profit: -a };
    case 'adjustment': {
      const cash = e.cashDelta ?? 0;
      const float = e.floatDelta ?? 0;
      const costsTheBusiness = e.adjustmentReason === 'pos_fees' || e.adjustmentReason === 'expense';
      return { cash, float, profit: costsTheBusiness ? cash + float : 0 };
    }
    case 'reversal':
      return NONE;
  }
}

/** Ids that no longer count because a later entry voided or corrected them. */
export function cancelledIds(entries: Entry[]): Set<string> {
  const out = new Set<string>();
  for (const e of entries) {
    if ((e.linkKind === 'voids' || e.linkKind === 'corrects') && e.linkId) out.add(e.linkId);
  }
  return out;
}

/** Entries that still count, in time order. Reversal markers are dropped. */
export function liveEntries(entries: Entry[]): Entry[] {
  const cancelled = cancelledIds(entries);
  return entries
    .filter((e) => !cancelled.has(e.id) && e.type !== 'reversal')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Pending entries not yet settled, reversed or cancelled, across every day. Oldest first. */
export function openPending(allEntries: Entry[]): Entry[] {
  const closed = cancelledIds(allEntries);
  for (const e of allEntries) {
    if ((e.linkKind === 'settles' || e.linkKind === 'reverses') && e.linkId) closed.add(e.linkId);
  }
  return allEntries
    .filter((e) => e.status === 'pending' && !closed.has(e.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export interface DaySummary {
  expectedCash: Kobo;
  expectedFloat: Kobo;
  profit: Kobo;
  charges: Kobo;
  /** Provider fees, on entries and in 'pos_fees' adjustments. Positive number. */
  fees: Kobo;
  /** Expenses, as entries and as 'expense' adjustments. Positive number. */
  expenses: Kobo;
  /** Money marked "I don't know" at closing. Positive number. */
  missing: Kobo;
  /** Customer transactions logged (done or pending), not counting adjustments. */
  count: number;
}

const CUSTOMER_TYPES = new Set(['withdrawal', 'transfer', 'deposit', 'bill']);

/**
 * The day's numbers, always worked out from its entries and never stored.
 * Pass every entry you have (any day): cancellations can point across days.
 */
export function summarizeDay(day: Day, allEntries: Entry[]): DaySummary {
  const s: DaySummary = {
    expectedCash: day.openingCash,
    expectedFloat: day.openingFloat,
    profit: 0,
    charges: 0,
    fees: 0,
    expenses: 0,
    missing: 0,
    count: 0,
  };
  for (const e of liveEntries(allEntries)) {
    if (e.dayId !== day.id) continue;
    const fx = effectOf(e);
    s.expectedCash += fx.cash;
    s.expectedFloat += fx.float;
    s.profit += fx.profit;
    if (CUSTOMER_TYPES.has(e.type)) {
      s.count += 1;
      if (e.status === 'done') s.charges += e.charge;
    }
    if (e.status === 'done') s.fees += e.fee;
    if (e.type === 'expense') s.expenses += e.amount;
    if (e.type === 'adjustment') {
      const total = (e.cashDelta ?? 0) + (e.floatDelta ?? 0);
      if (e.adjustmentReason === 'pos_fees') s.fees += -total;
      if (e.adjustmentReason === 'expense') s.expenses += -total;
      if (e.adjustmentReason === 'unknown' && total < 0) s.missing += -total;
    }
  }
  return s;
}

export interface Variance {
  /** actual − expected. Negative = short, positive = over. */
  cash: Kobo;
  float: Kobo;
}

export function variance(summary: DaySummary, actualCash: Kobo, actualFloat: Kobo): Variance {
  return { cash: actualCash - summary.expectedCash, float: actualFloat - summary.expectedFloat };
}

export function isBalanced(v: Variance): boolean {
  return v.cash === 0 && v.float === 0;
}

/**
 * Entries that settle a pending one ("I was credited"): a done copy of it on the settling day,
 * plus, when cash was already paid out for it at an earlier closing, a 'pending_cash'
 * adjustment that gives that cash back so it is only taken once.
 */
export function settlementFor(pending: Entry, allEntries: Entry[]): Array<Omit<Entry, 'id' | 'dayId' | 'createdAt'>> {
  const cancelled = cancelledIds(allEntries);
  const paidOut = allEntries
    .filter((e) => !cancelled.has(e.id) && e.adjustmentReason === 'pending_cash' && e.linkId === pending.id)
    .reduce((sum, e) => sum + (e.cashDelta ?? 0), 0);
  const { id: _id, dayId: _day, createdAt: _at, ...rest } = pending;
  const out: Array<Omit<Entry, 'id' | 'dayId' | 'createdAt'>> = [
    { ...rest, status: 'done', linkKind: 'settles', linkId: pending.id },
  ];
  if (paidOut !== 0) {
    out.push({
      type: 'adjustment',
      amount: Math.abs(paidOut),
      charge: 0,
      fee: 0,
      chargeMethod: null,
      chargeCustom: false,
      status: 'done',
      adjustmentReason: 'pending_cash',
      cashDelta: -paidOut,
      floatDelta: 0,
      linkId: pending.id,
    });
  }
  return out;
}

/** Opening balances for a new page: yesterday's counted closing amounts, if it was closed. */
export function carryOver(previous: Day | null): { cash: Kobo; float: Kobo; floats: Record<string, Kobo> } | null {
  if (!previous || previous.closingCash === null || previous.closingFloat === null) return null;
  const floats: Record<string, Kobo> = {};
  for (const p of dayPos(previous)) floats[p.id] = p.closing ?? 0;
  return { cash: previous.closingCash, float: previous.closingFloat, floats };
}

/* ---------- Several POS on one page ---------- */

/** The id older, single-POS pages use. */
export const MAIN_POS = 'main';

/** The page's POS, oldest first. Pages from before several POS existed get one "main" POS. */
export function dayPos(day: Day): DayPos[] {
  if (day.pos && day.pos.length) return day.pos;
  return [{ id: MAIN_POS, provider: 'other', name: null, opening: day.openingFloat, closing: day.closingFloat }];
}

/** Which of the page's POS an entry belongs to (its own, or the first one). */
export function posOf(day: Day, e: Entry): string {
  const list = dayPos(day);
  return e.posId && list.some((p) => p.id === e.posId) ? e.posId : list[0]!.id;
}

/** Expected balance on each POS: its opening plus every live entry's POS effect on it. */
export function expectedFloats(day: Day, allEntries: Entry[]): Record<string, Kobo> {
  const out: Record<string, Kobo> = {};
  for (const p of dayPos(day)) out[p.id] = p.opening;
  for (const e of liveEntries(allEntries)) {
    if (e.dayId !== day.id) continue;
    const id = posOf(day, e);
    out[id] = (out[id] ?? 0) + effectOf(e).float;
  }
  return out;
}

export interface PosVariance {
  /** actual − expected cash. */
  cash: Kobo;
  /** actual − expected, per POS id. */
  floats: Record<string, Kobo>;
}

export function posVariance(day: Day, allEntries: Entry[], actualCash: Kobo, actualFloats: Record<string, Kobo>): PosVariance {
  const summary = summarizeDay(day, allEntries);
  const expected = expectedFloats(day, allEntries);
  const floats: Record<string, Kobo> = {};
  for (const id of Object.keys(expected)) floats[id] = (actualFloats[id] ?? 0) - expected[id]!;
  return { cash: actualCash - summary.expectedCash, floats };
}

export function isPosBalanced(v: PosVariance): boolean {
  return v.cash === 0 && Object.values(v.floats).every((g) => g === 0);
}

export function nextPageNo(previous: Day | null): number {
  return previous ? previous.pageNo + 1 : 1;
}
