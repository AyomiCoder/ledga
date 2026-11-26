import type { AdjustmentReason, Entry, EntryType } from '@ledjah/ledger';
import type { Language, Provider } from './db';
import { locale, t } from './i18n';

/**
 * Labels in plain words agents use (no accounting jargon). These are the English source text;
 * read them through the functions below so they come out in the agent's language.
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
  balance_update: 'Balance updated',
};

export const PROVIDER_LABEL: Record<Provider, string> = {
  moniepoint: 'Moniepoint',
  opay: 'OPay',
  palmpay: 'Palmpay',
  other: 'Other',
};

export const typeLabel = (type: EntryType) => t(TYPE_LABEL[type]);
export const providerLabel = (p: Provider) => (p === 'other' ? t('Other') : PROVIDER_LABEL[p]);

export const LANGUAGES: Array<{ id: Language; name: string; native?: string }> = [
  { id: 'en', name: 'English' },
  { id: 'pcm', name: 'Pidgin', native: 'Make we yarn Pidgin' },
  { id: 'yo', name: 'Yorùbá', native: 'Èdè Yorùbá' },
  { id: 'ha', name: 'Hausa', native: 'Harshen Hausa' },
  { id: 'ig', name: 'Igbo', native: 'Asụsụ Igbo' },
];

/** Short form for lists: "Collected cash · Yesterday, 11:00 am". */
const PENDING_VERB: Partial<Record<EntryType, { short: string; tried: string }>> = {
  withdrawal: { short: 'Collected cash', tried: '{who} tried to collect cash.' },
  transfer: { short: 'Sent money', tried: '{who} sent money.' },
  deposit: { short: 'Deposit', tried: '{who} made a deposit.' },
};

export const pendingShort = (e: Entry) => (PENDING_VERB[e.type] ? t(PENDING_VERB[e.type]!.short) : entryLabel(e));
export const pendingTried = (e: Entry, who: string) => t(PENDING_VERB[e.type]?.tried ?? '{who} made a transaction.', { who });

export function entryLabel(e: Entry): string {
  if (e.type === 'expense' && e.note) return e.note;
  if (e.type === 'adjustment' && e.adjustmentReason) return t(REASON_LABEL[e.adjustmentReason]);
  return typeLabel(e.type);
}

export function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
}

export function dateLabel(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
}

export function ageLabel(iso: string, now = Date.now()): string {
  const mins = Math.floor((now - Date.parse(iso)) / 60_000);
  if (mins < 60) return t('{n} min ago', { n: Math.max(mins, 1) });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('{n} hr ago', { n: hours });
  const days = Math.floor(hours / 24);
  return days === 1 ? t('Yesterday') : t('{n} days ago', { n: days });
}

/** "Today, 3:00 pm", "Yesterday, 11:00 am", "Friday, 9:12 am", or "12 Nov, 9:12 am". */
export function whenLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = calendarDaysBetween(d, now);
  const time = timeLabel(iso);
  if (days === 0) return t('Today, {time}', { time });
  if (days === 1) return t('Yesterday, {time}', { time });
  if (days < 7) return `${weekday(d)}, ${time}`;
  return `${d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}, ${time}`;
}

export function weekday(d: Date): string {
  return d.toLocaleDateString(locale(), { weekday: 'long' });
}

/** Whole calendar days from a to b (local time). */
export function calendarDaysBetween(a: Date, b: Date): number {
  const start = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const end = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
  return Math.round((end - start) / 86_400_000);
}

/** "Today", "1 day", "3 days". */
export function waitLabel(iso: string, now = new Date()): string {
  const n = calendarDaysBetween(new Date(iso), now);
  return n === 0 ? t('Today') : n === 1 ? t('1 day') : t('{n} days', { n });
}

/** 0803 456 7890 from +2348034567890 or 08034567890. */
export function phoneLabel(raw: string): string {
  const d = raw.replace(/[^0-9]/g, '').replace(/^234/, '0');
  const local = d.startsWith('0') ? d : '0' + d;
  return local.length === 11 ? `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}` : raw;
}

/** "Thu 26 Nov, 4:30 pm": the full date and time, for things that already happened. */
export function dateTimeLabel(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })}, ${timeLabel(iso)}`;
}

/** Entries the agent sees in lists and the day book. Balance updates count but stay out of sight. */
export const shownInBook = (e: Entry) => e.adjustmentReason !== 'balance_update';
