/** Money is always an integer number of kobo (₦1 = 100 kobo). Never use fractions. */
export type Kobo = number;

export type EntryType =
  | 'withdrawal' // Customer collected cash
  | 'transfer' // Customer sent money
  | 'deposit'
  | 'bill' // Bills and airtime
  | 'move_to_float' // Move money: cash to POS
  | 'move_to_cash' // Move money: POS to cash
  | 'expense'
  | 'adjustment' // Accounts for a gap at closing
  | 'reversal'; // No-effect marker that undoes or closes another entry (see LinkKind)

export type ChargeMethod = 'cash' | 'swipe';
export type EntryStatus = 'done' | 'pending';

/**
 * Entries are append-only. Changes are new entries that point at an older one:
 * - settles:  a done copy of a pending entry ("I was credited"), dated when resolved
 * - reverses: (type 'reversal') closes a pending entry with no balance change ("Reversed to customer")
 * - voids:    (type 'reversal') cancels an entry, e.g. Undo or delete
 * - corrects: a replacement for an older entry; the older one stops counting
 */
export type LinkKind = 'settles' | 'reverses' | 'voids' | 'corrects';

export type AdjustmentReason =
  | 'pos_fees' // provider fees taken from the POS balance; reduces profit
  | 'expense' // agent spent it on the business; reduces profit
  | 'personal' // agent took it for themselves; not a business cost
  | 'unknown' // missing money
  | 'extra' // more money than expected, cause unknown
  /**
   * Cash already paid out for a pending withdrawal (linkId = the pending entry).
   * When it settles, an equal and opposite 'pending_cash' adjustment is added so cash is not taken twice.
   */
  | 'pending_cash';

export interface Entry {
  id: string;
  dayId: string;
  type: EntryType;
  amount: Kobo;
  charge: Kobo;
  /** Provider fee on this entry, if known. Usually 0; fees are often settled with a 'pos_fees' adjustment. */
  fee: Kobo;
  chargeMethod: ChargeMethod | null;
  /** True when the agent changed the charge for this customer only. */
  chargeCustom: boolean;
  status: EntryStatus;
  linkKind?: LinkKind | null;
  linkId?: string | null;
  /** Adjustments only: why, and the signed change to cash and POS balance. */
  adjustmentReason?: AdjustmentReason | null;
  cashDelta?: Kobo | null;
  floatDelta?: Kobo | null;
  customerPhone?: string | null;
  reference?: string | null;
  note?: string | null;
  /** ISO timestamp from the phone. */
  createdAt: string;
}

export interface Day {
  id: string;
  pageNo: number;
  /** Local calendar date, YYYY-MM-DD. */
  date: string;
  openingCash: Kobo;
  openingFloat: Kobo;
  closingCash: Kobo | null;
  closingFloat: Kobo | null;
  closedAt: string | null;
}

export interface Band {
  min: Kobo;
  max: Kobo;
  charge: Kobo;
}

export type RateCardKind = 'withdrawal' | 'transfer';

export interface RateCard {
  kind: RateCardKind;
  bands: Band[];
  defaultChargeMethod: ChargeMethod;
}

/** How one entry moves the day's numbers. */
export interface Effect {
  cash: Kobo;
  float: Kobo;
  profit: Kobo;
}
