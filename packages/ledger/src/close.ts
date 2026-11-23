import { effectOf, liveEntries } from './balances';
import type { Variance } from './balances';
import type { AdjustmentReason, ChargeMethod, Entry, Kobo, RateCard } from './types';

/**
 * Likely causes for a gap at closing, best first (the PRD's priority order):
 *  1. mirrored gap: cash and POS balance moved opposite ways by one missing transaction
 *  2. a pending transaction that explains it
 *  3. a duplicate entry (same type and amount within 2 minutes)
 * Logging-rate drops (hint 4 in the PRD) need per-hour history; not done yet.
 */
export type Suggestion =
  | { kind: 'unlogged'; type: 'withdrawal' | 'transfer'; amount: Kobo; charge: Kobo; chargeMethod: ChargeMethod }
  | { kind: 'pending'; entryId: string; amount: Kobo; explains: 'cash_given' | 'credited' }
  | { kind: 'duplicate'; entryId: string; amount: Kobo };

/** Provider fees are often not logged, so the POS side of a match may be off by a small fee. */
export function feeTolerance(amount: Kobo): Kobo {
  return Math.max(Math.round(Math.abs(amount) * 0.01), 5_000); // 1%, at least ₦50
}

/** True when `got` is `want` minus a fee in [0, tolerance]. */
function withinFee(got: Kobo, want: Kobo, amount: Kobo): boolean {
  const diff = want - got;
  return diff >= 0 && diff <= feeTolerance(amount);
}

function unloggedCandidates(v: Variance, cards: RateCard[]): Suggestion[] {
  const out: Suggestion[] = [];
  const wd = cards.find((c) => c.kind === 'withdrawal');
  const tr = cards.find((c) => c.kind === 'transfer');

  // Missing withdrawal: cash short, POS over.
  if (v.cash < 0 && v.float > 0 && wd) {
    for (const band of wd.bands) {
      // Charge taken in cash: cash = −A + c, float = A − fee.
      const a = -v.cash + band.charge;
      if (a >= band.min && a <= band.max && withinFee(v.float, a, a)) {
        out.push({ kind: 'unlogged', type: 'withdrawal', amount: a, charge: band.charge, chargeMethod: 'cash' });
      }
      // Charge added to swipe: cash = −A, float = A + c − fee.
      const s = -v.cash;
      if (s >= band.min && s <= band.max && withinFee(v.float, s + band.charge, s)) {
        out.push({ kind: 'unlogged', type: 'withdrawal', amount: s, charge: band.charge, chargeMethod: 'swipe' });
      }
    }
  }

  // Missing transfer or deposit: cash over, POS short. cash = A + c, float = −A − fee.
  if (v.cash > 0 && v.float < 0 && tr) {
    for (const band of tr.bands) {
      const a = v.cash - band.charge;
      if (a >= band.min && a <= band.max && withinFee(v.float, -a, a)) {
        out.push({ kind: 'unlogged', type: 'transfer', amount: a, charge: band.charge, chargeMethod: 'cash' });
      }
    }
  }
  return out;
}

function pendingCandidates(v: Variance, pending: Entry[]): Suggestion[] {
  const out: Suggestion[] = [];
  for (const p of pending) {
    // The agent paid out cash although the money never arrived: only cash is short.
    if (p.type === 'withdrawal' && v.float === 0 && (v.cash === -p.amount || v.cash === -p.amount + p.charge)) {
      out.push({ kind: 'pending', entryId: p.id, amount: p.amount, explains: 'cash_given' });
      continue;
    }
    // The money did arrive: the gap is the whole entry's effect.
    const fx = effectOf({ ...p, status: 'done' });
    if (v.cash === fx.cash && withinFee(v.float, fx.float, p.amount)) {
      out.push({ kind: 'pending', entryId: p.id, amount: p.amount, explains: 'credited' });
    }
  }
  return out;
}

const TWO_MINUTES = 2 * 60 * 1000;

function duplicateCandidates(v: Variance, dayEntries: Entry[]): Suggestion[] {
  const out: Suggestion[] = [];
  const live = liveEntries(dayEntries).filter((e) => e.status === 'done' && e.type !== 'adjustment');
  for (let i = 1; i < live.length; i++) {
    const later = live[i]!;
    for (let j = i - 1; j >= 0; j--) {
      const earlier = live[j]!;
      const gap = Date.parse(later.createdAt) - Date.parse(earlier.createdAt);
      if (gap > TWO_MINUTES) break;
      if (earlier.type !== later.type || earlier.amount !== later.amount) continue;
      // Removing the later copy would change expected by −effect; it fits if that closes the gap.
      const fx = effectOf(later);
      if (v.cash + fx.cash === 0 && Math.abs(v.float + fx.float) <= feeTolerance(later.amount)) {
        out.push({ kind: 'duplicate', entryId: later.id, amount: later.amount });
      }
      break;
    }
  }
  return out;
}

export function suggestCauses(input: {
  variance: Variance;
  cards: RateCard[];
  openPending: Entry[];
  dayEntries: Entry[];
}): Suggestion[] {
  const { variance: v } = input;
  if (v.cash === 0 && v.float === 0) return [];
  return [
    ...unloggedCandidates(v, input.cards),
    ...pendingCandidates(v, input.openPending),
    ...duplicateCandidates(v, input.dayEntries),
  ];
}

/**
 * The adjustment that makes one side balance, for "POS fees", "I took it out" or "I don't know".
 * The delta is the variance itself (negative when short), so expected moves to actual.
 */
export function adjustmentFor(
  side: 'cash' | 'float',
  gap: Kobo,
  reason: AdjustmentReason,
): Pick<Entry, 'type' | 'amount' | 'cashDelta' | 'floatDelta' | 'adjustmentReason'> {
  return {
    type: 'adjustment',
    amount: Math.abs(gap),
    cashDelta: side === 'cash' ? gap : 0,
    floatDelta: side === 'float' ? gap : 0,
    adjustmentReason: reason,
  };
}
