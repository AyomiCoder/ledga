import type { AdjustmentReason, Entry, EntryType } from '@ledjah/ledger';
import type { Provider } from './db';

/**
 * Every word the agent reads, in one place, in plain words agents use (no accounting jargon).
 * English only for now; Pidgin, Yoruba, Hausa and Igbo will be sibling dictionaries.
 */
export const TYPE_LABEL: Record<EntryType, string> = {
  withdrawal: 'Customer collected cash',
  transfer: 'Customer sent money',
  deposit: 'Deposit',
  bill: 'Bills & airtime',
  move_to_float: 'Moved cash to POS',
  move_to_cash: 'Moved POS to cash',
  expense: 'Expense',
  adjustment: 'Closing note',
  reversal: 'Reversed',
};

export const REASON_LABEL: Record<AdjustmentReason, string> = {
  pos_fees: 'POS fees',
  expense: 'Spent on the business',
  personal: 'Took out for myself',
  unknown: 'Missing money',
  extra: 'Extra money',
  pending_cash: 'Paid out for pending',
};

export const PROVIDER_LABEL: Record<Provider, string> = {
  moniepoint: 'Moniepoint',
  opay: 'OPay',
  palmpay: 'Palmpay',
  other: 'Other',
};

export function entryLabel(e: Entry): string {
  if (e.type === 'expense' && e.note) return e.note;
  if (e.type === 'adjustment' && e.adjustmentReason) return REASON_LABEL[e.adjustmentReason];
  return TYPE_LABEL[e.type];
}

export function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
}

export function dateLabel(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' });
}

export function ageLabel(iso: string, now = Date.now()): string {
  const mins = Math.floor((now - Date.parse(iso)) / 60_000);
  if (mins < 60) return `${Math.max(mins, 1)} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'Yesterday' : `${days} days ago`;
}
