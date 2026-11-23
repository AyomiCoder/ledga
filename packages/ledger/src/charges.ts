import { naira } from './money';
import type { Band, EntryType, Kobo, RateCard, RateCardKind } from './types';

/** The PRD's default withdrawal table: about 2% on small amounts, tapering to 1% at ₦100,000. */
export const DEFAULT_BANDS: Band[] = [
  [1, 5_000, 100],
  [5_001, 9_999, 150],
  [10_000, 14_999, 200],
  [15_000, 19_999, 250],
  [20_000, 29_999, 300],
  [30_000, 39_999, 400],
  [40_000, 49_999, 500],
  [50_000, 59_999, 600],
  [60_000, 69_999, 700],
  [70_000, 79_999, 800],
  [80_000, 89_999, 900],
  [90_000, 100_000, 1_000],
].map(([min, max, charge]) => ({ min: naira(min!), max: naira(max!), charge: naira(charge!) }));

/** Quick picks shown when changing the charge for one customer. */
export const QUICK_CHARGES: Kobo[] = [0, 50, 100, 150, 200].map(naira);

export function defaultRateCards(): RateCard[] {
  return [
    { kind: 'withdrawal', bands: DEFAULT_BANDS.map((b) => ({ ...b })), defaultChargeMethod: 'cash' },
    { kind: 'transfer', bands: DEFAULT_BANDS.map((b) => ({ ...b })), defaultChargeMethod: 'cash' },
  ];
}

/** Which table an entry type takes its charge from, if any. */
export function rateCardKindFor(type: EntryType): RateCardKind | null {
  if (type === 'withdrawal') return 'withdrawal';
  if (type === 'transfer' || type === 'deposit') return 'transfer';
  return null;
}

/**
 * The table's charge for an amount, or null when the agent must type it
 * (above the top band, or zero).
 *
 * Bands are written in whole naira (₦5,000 then ₦5,001), so an amount with kobo can
 * fall between two bands. It takes the highest band whose minimum it has reached.
 */
export function chargeFor(bands: Band[], amount: Kobo): Kobo | null {
  if (amount <= 0 || bands.length === 0) return null;
  const sorted = [...bands].sort((a, b) => a.min - b.min);
  const top = sorted[sorted.length - 1]!;
  if (amount > top.max) return null;
  let found: Band | null = null;
  for (const band of sorted) {
    if (band.min <= amount) found = band;
    else break;
  }
  return found ? found.charge : sorted[0]!.charge;
}

export function chargeForEntry(cards: RateCard[], type: EntryType, amount: Kobo): Kobo | null {
  const kind = rateCardKindFor(type);
  if (!kind) return type === 'bill' ? 0 : null;
  const card = cards.find((c) => c.kind === kind);
  return card ? chargeFor(card.bands, amount) : null;
}
