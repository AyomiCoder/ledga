import {
  carryOver,
  dayPos,
  defaultRateCards,
  expectedFloats,
  nextPageNo,
  settlementFor,
  summarizeDay,
  type AdjustmentReason,
  type Entry,
  type Kobo,
  type RateCard,
} from '@ledjah/ledger';
import { db, deleteKV, getKV, setKV, type Business, type StoredDay, type StoredEntry } from './db';
import { isInFlight } from './sync';
import { openingPos, posAccounts } from './pos';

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

/** Opens a new page with the cash at hand and each POS's balance (by POS id). */
export async function startDay(opening: { cash: Kobo; floats: Record<string, Kobo> }): Promise<StoredDay> {
  const accounts = posAccounts(await getKV('business'));
  const pos = openingPos(accounts, opening.floats);
  return db.transaction('rw', db.days, async () => {
    const prev = await latestDay();
    if (prev && !prev.closedAt) return prev; // one open page at a time
    const day: StoredDay = {
      id: newId(),
      pageNo: nextPageNo(prev ?? null),
      date: localDate(),
      openingCash: opening.cash,
      openingFloat: pos.reduce((sum, p) => sum + p.opening, 0),
      pos,
      closingCash: null,
      closingFloat: null,
      closedAt: null,
      updatedAt: now(),
      synced: 0,
    };
    await db.days.add(day);
    return day;
  }).then(async (day) => {
    await deleteKV('newPosBalances'); // used up by this page
    return day;
  });
}

/** What the Start Day screen offers: yesterday's counted closing, or nothing on the first day. */
/** Yesterday's counted closing, per POS. A POS added since then starts at ₦0. */
export async function suggestedOpening(): Promise<{ cash: Kobo; floats: Record<string, Kobo> } | null> {
  const prev = carryOver((await latestDay()) ?? null);
  if (!prev) return null;
  const added = (await getKV('newPosBalances')) ?? {};
  const floats: Record<string, Kobo> = {};
  for (const a of posAccounts(await getKV('business'))) floats[a.id] = prev.floats[a.id] ?? added[a.id] ?? 0;
  return { cash: prev.cash, floats };
}

export async function completeSetup(input: {
  business: Business;
  cards: RateCard[];
  openingCash: Kobo;
  openingFloats: Record<string, Kobo>;
}): Promise<void> {
  await setKV('business', input.business);
  await saveRateCards(input.cards);
  await startDay({ cash: input.openingCash, floats: input.openingFloats });
}

export type NewEntry = Omit<Entry, 'id' | 'createdAt' | 'dayId'> & { dayId: string };

export async function addEntry(input: NewEntry): Promise<string> {
  const e: StoredEntry = { ...input, id: newId(), createdAt: now(), synced: 0 };
  await db.entries.add(e);
  return e.id;
}

/**
 * Undo or delete. An entry the server has not seen is simply removed;
 * one it has seen (or is being sent right now) gets a 'voids' marker, because entries are append-only.
 */
export async function removeEntry(id: string): Promise<void> {
  await db.transaction('rw', db.entries, async () => {
    const e = await db.entries.get(id);
    if (!e) return;
    if (!e.synced && !isInFlight(id)) {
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
  /** For a POS gap: which POS. */
  posId?: string;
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
    posId: input.side === 'float' ? input.posId ?? null : null,
  });
}

/**
 * The agent's cash at hand or a POS balance changed outside a transaction (funded the POS, took cash to the
 * bank): record what they have now. Saved as a hidden adjustment; the server keeps it in an audit log.
 */
export async function updateBalance(dayId: string, account: { side: 'cash' } | { side: 'float'; posId: string }, now: Kobo): Promise<boolean> {
  const day = await db.days.get(dayId);
  if (!day) return false;
  const entries = await bookFor(dayId);
  const before = account.side === 'cash' ? summarizeDay(day, entries).expectedCash : expectedFloats(day, entries)[account.posId] ?? 0;
  const delta = now - before;
  if (delta === 0) return false;
  await addEntry({
    dayId,
    type: 'adjustment',
    amount: Math.abs(delta),
    charge: 0,
    fee: 0,
    chargeMethod: null,
    chargeCustom: false,
    status: 'done',
    adjustmentReason: 'balance_update',
    cashDelta: account.side === 'cash' ? delta : null,
    floatDelta: account.side === 'float' ? delta : null,
    posId: account.side === 'float' ? account.posId : null,
    balanceBefore: before,
  });
  return true;
}

/** Signs the page. Edits after this are new entries on a later page. */
export async function closeDay(dayId: string, actual: { cash: Kobo; floats: Record<string, Kobo> }): Promise<void> {
  const day = await db.days.get(dayId);
  if (!day) return;
  const pos = dayPos(day).map((p) => ({ ...p, closing: actual.floats[p.id] ?? 0 }));
  await db.days.update(dayId, {
    closingCash: actual.cash,
    closingFloat: pos.reduce((sum, p) => sum + (p.closing ?? 0), 0),
    pos,
    closedAt: now(),
    updatedAt: now(),
    synced: 0,
  });
}

/** Adds a POS to the agent's list. If a page is open, it joins that page with its current balance. */
export async function addPos(account: { id: string; provider: Business['provider']; name?: string }, balance: Kobo): Promise<void> {
  await db.transaction('rw', db.kv, db.days, async () => {
    const business = await getKV('business');
    if (!business) return;
    const accounts = posAccounts(business);
    if (accounts.some((a) => a.id === account.id)) return;
    await setKV('business', { ...business, pos: [...accounts, account] });
    const open = await openDay();
    if (open) {
      const pos = [...dayPos(open), { id: account.id, provider: account.provider, name: account.name ?? null, opening: balance, closing: null }];
      await db.days.update(open.id, { pos, openingFloat: open.openingFloat + balance, updatedAt: now(), synced: 0 });
    } else {
      // No page open: keep the balance for when the next page starts.
      await setKV('newPosBalances', { ...((await getKV('newPosBalances')) ?? {}), [account.id]: balance });
    }
  });
}

/** Removes a POS that has never been used in an entry. */
export async function removePos(id: string): Promise<boolean> {
  return db.transaction('rw', db.kv, db.days, db.entries, async () => {
    const business = await getKV('business');
    const accounts = posAccounts(business);
    if (!business || accounts.length < 2) return false;
    const used = await db.entries.filter((e) => e.posId === id).count();
    if (used > 0) return false;
    await setKV('business', { ...business, pos: accounts.filter((a) => a.id !== id) });
    const open = await openDay();
    if (open) {
      const gone = dayPos(open).find((p) => p.id === id);
      if (gone) {
        await db.days.update(open.id, {
          pos: dayPos(open).filter((p) => p.id !== id), openingFloat: open.openingFloat - gone.opening, updatedAt: now(), synced: 0,
        });
      }
    }
    return true;
  });
}
