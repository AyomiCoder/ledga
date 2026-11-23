import {
  carryOver,
  defaultRateCards,
  nextPageNo,
  settlementFor,
  type AdjustmentReason,
  type Entry,
  type Kobo,
  type RateCard,
} from '@ledjah/ledger';
import { db, getKV, setKV, type Business, type StoredDay, type StoredEntry } from './db';

/** UUID v4. crypto.randomUUID only exists on https/localhost, so fall back for LAN testing. */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Local calendar date as YYYY-MM-DD (not UTC: an agent's day ends at their midnight). */
export function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const now = () => new Date().toISOString();

export async function latestDay(): Promise<StoredDay | undefined> {
  return db.days.orderBy('pageNo').last();
}

/** The open page, if there is one. */
export async function openDay(): Promise<StoredDay | undefined> {
  const d = await latestDay();
  return d && !d.closedAt ? d : undefined;
}

export async function rateCards(): Promise<RateCard[]> {
  return (await getKV('rateCards'))?.cards ?? defaultRateCards();
}

export async function saveRateCards(cards: RateCard[]): Promise<void> {
  await setKV('rateCards', { cards, updatedAt: now(), synced: 0 });
}

export async function startDay(opening: { cash: Kobo; float: Kobo }): Promise<StoredDay> {
  return db.transaction('rw', db.days, async () => {
    const prev = await latestDay();
    if (prev && !prev.closedAt) return prev; // one open page at a time
    const day: StoredDay = {
      id: newId(),
      pageNo: nextPageNo(prev ?? null),
      date: localDate(),
      openingCash: opening.cash,
      openingFloat: opening.float,
      closingCash: null,
      closingFloat: null,
      closedAt: null,
      updatedAt: now(),
      synced: 0,
    };
    await db.days.add(day);
    return day;
  });
}

/** What the Start Day screen offers: yesterday's counted closing, or nothing on the first day. */
export async function suggestedOpening(): Promise<{ cash: Kobo; float: Kobo } | null> {
  return carryOver((await latestDay()) ?? null);
}

export async function completeSetup(input: {
  business: Business;
  cards: RateCard[];
  openingCash: Kobo;
  openingFloat: Kobo;
}): Promise<void> {
  await setKV('business', input.business);
  await saveRateCards(input.cards);
  await startDay({ cash: input.openingCash, float: input.openingFloat });
}

export type NewEntry = Omit<Entry, 'id' | 'createdAt' | 'dayId'> & { dayId: string };

export async function addEntry(input: NewEntry): Promise<string> {
  const e: StoredEntry = { ...input, id: newId(), createdAt: now(), synced: 0 };
  await db.entries.add(e);
  return e.id;
}

/**
 * Undo or delete. An entry the server has not seen is simply removed;
 * one it has seen gets a 'voids' marker, because entries are append-only.
 */
export async function removeEntry(id: string): Promise<void> {
  await db.transaction('rw', db.entries, async () => {
    const e = await db.entries.get(id);
    if (!e) return;
    if (!e.synced) {
      await db.entries.delete(id);
      return;
    }
    await db.entries.add(marker(e.dayId, 'voids', id));
  });
}

function marker(dayId: string, linkKind: 'voids' | 'reverses', linkId: string): StoredEntry {
  return {
    id: newId(),
    dayId,
    type: 'reversal',
    amount: 0,
    charge: 0,
    fee: 0,
    chargeMethod: null,
    chargeCustom: false,
    status: 'done',
    linkKind,
    linkId,
    createdAt: now(),
    synced: 0,
  };
}

/** Everything that can affect a page: its own entries, open pending ones, and anything linking across days. */
export async function bookFor(dayId: string): Promise<StoredEntry[]> {
  const [own, pending, linking] = await Promise.all([
    db.entries.where('dayId').equals(dayId).toArray(),
    db.entries.where('status').equals('pending').toArray(),
    db.entries.where('linkId').notEqual('').toArray(),
  ]);
  const byId = new Map<string, StoredEntry>();
  for (const e of [...own, ...pending, ...linking]) byId.set(e.id, e);
  return [...byId.values()];
}

/** "I was credited": the money came in. Applied to the page that is open now. */
export async function settlePending(pendingId: string, dayId: string): Promise<void> {
  await db.transaction('rw', db.entries, async () => {
    const p = await db.entries.get(pendingId);
    if (!p || p.status !== 'pending') return;
    const all = await db.entries.where('linkId').equals(pendingId).toArray();
    let i = 0;
    for (const part of settlementFor(p, [p, ...all])) {
      // Stagger timestamps by 1ms so the copy and its adjustment keep their order.
      const createdAt = new Date(Date.now() + i++).toISOString();
      await db.entries.add({ ...part, id: newId(), dayId, createdAt, synced: 0 });
    }
  });
}

/** "Reversed to customer": closes it with no balance change. */
export async function reversePending(pendingId: string, dayId: string): Promise<void> {
  await db.entries.add(marker(dayId, 'reverses', pendingId));
}

/** Saves the agent's answer to "What happened to the ₦X?" as an adjustment, so the page balances. */
export async function accountForGap(input: {
  dayId: string;
  side: 'cash' | 'float';
  gap: Kobo;
  reason: AdjustmentReason;
  linkId?: string;
}): Promise<void> {
  await addEntry({
    dayId: input.dayId,
    type: 'adjustment',
    amount: Math.abs(input.gap),
    charge: 0,
    fee: 0,
    chargeMethod: null,
    chargeCustom: false,
    status: 'done',
    adjustmentReason: input.reason,
    cashDelta: input.side === 'cash' ? input.gap : 0,
    floatDelta: input.side === 'float' ? input.gap : 0,
    linkId: input.linkId ?? null,
  });
}

/** Signs the page. Edits after this are new entries on a later page. */
export async function closeDay(dayId: string, actual: { cash: Kobo; float: Kobo }): Promise<void> {
  await db.days.update(dayId, {
    closingCash: actual.cash,
    closingFloat: actual.float,
    closedAt: now(),
    updatedAt: now(),
    synced: 0,
  });
}
