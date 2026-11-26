import { liveQuery } from 'dexie';
import type { Band, Day, DayPos, Entry, RateCard } from '@ledjah/ledger';
import { api, ApiError, getMe, renameBusiness, type ApiDays } from './api';
import { db, deleteKV, getKV, setKV, type Billing, type StoredDay, type StoredEntry } from './db';

/**
 * Backup to the server. The phone stays the source of truth: everything is written locally first,
 * then pushed in the background. The server is idempotent, so sending a row twice is harmless.
 */

/* ---------- Wire format (snake_case, kobo) ---------- */

interface WireDay {
  id: string; page_no: number; date: string;
  opening_cash_kobo: number; opening_float_kobo: number;
  closing_cash_kobo: number | null; closing_float_kobo: number | null;
  closed_at: string | null; updated_at: string;
  pos: Array<{ id: string; provider: string; name: string | null; opening_kobo: number; closing_kobo: number | null }> | null;
}
interface WireEntry {
  id: string; day_id: string; type: string; amount_kobo: number; charge_kobo: number; fee_kobo: number;
  charge_method: string | null; charge_custom: boolean; status: string;
  link_kind: string | null; link_id: string | null; adjustment_reason: string | null;
  cash_delta_kobo: number | null; float_delta_kobo: number | null;
  customer_phone: string | null; reference: string | null; note: string | null; created_at: string;
  pos_id: string | null; paid_with?: string | null; balance_before_kobo?: number | null;
}
interface WireRateCard {
  kind: string; default_charge_method: string; updated_at: string;
  bands: Array<{ min_kobo: number; max_kobo: number; charge_kobo: number }>;
}
interface PushResult {
  accepted: { days: string[]; entries: string[]; rate_cards: number };
  rejected: Array<{ id: string; code: string; message: string }> | null;
  cursor: number;
}
interface PullResult { days: WireDay[]; entries: WireEntry[]; rate_cards: WireRateCard[]; cursor: number; more: boolean }

const dayToWire = (d: StoredDay): WireDay => ({
  id: d.id, page_no: d.pageNo, date: d.date,
  opening_cash_kobo: d.openingCash, opening_float_kobo: d.openingFloat,
  closing_cash_kobo: d.closingCash, closing_float_kobo: d.closingFloat,
  closed_at: d.closedAt, updated_at: d.updatedAt,
  pos: d.pos?.length ? d.pos.map((p) => ({ id: p.id, provider: p.provider, name: p.name ?? null, opening_kobo: p.opening, closing_kobo: p.closing })) : null,
});
const dayFromWire = (w: WireDay): StoredDay => ({
  id: w.id, pageNo: w.page_no, date: w.date,
  openingCash: w.opening_cash_kobo, openingFloat: w.opening_float_kobo,
  closingCash: w.closing_cash_kobo, closingFloat: w.closing_float_kobo,
  closedAt: w.closed_at, updatedAt: w.updated_at, synced: 1,
  pos: w.pos?.length ? w.pos.map((p): DayPos => ({ id: p.id, provider: p.provider, name: p.name, opening: p.opening_kobo, closing: p.closing_kobo })) : null,
});
const entryToWire = (e: Entry): WireEntry => ({
  id: e.id, day_id: e.dayId, type: e.type, amount_kobo: e.amount, charge_kobo: e.charge, fee_kobo: e.fee,
  charge_method: e.chargeMethod, paid_with: e.paidWith ?? null,
  ...(e.balanceBefore != null ? { balance_before_kobo: e.balanceBefore } : {}), charge_custom: e.chargeCustom, status: e.status,
  link_kind: e.linkKind ?? null, link_id: e.linkId ?? null, adjustment_reason: e.adjustmentReason ?? null,
  cash_delta_kobo: e.cashDelta ?? null, float_delta_kobo: e.floatDelta ?? null,
  customer_phone: e.customerPhone ?? null, reference: e.reference ?? null, note: e.note ?? null, created_at: e.createdAt,
  pos_id: e.posId ?? null,
});
const entryFromWire = (w: WireEntry): StoredEntry => ({
  id: w.id, dayId: w.day_id, type: w.type as Entry['type'], amount: w.amount_kobo, charge: w.charge_kobo, fee: w.fee_kobo,
  chargeMethod: w.charge_method as Entry['chargeMethod'], paidWith: (w.paid_with ?? null) as Entry['paidWith'], chargeCustom: w.charge_custom, status: w.status as Entry['status'],
  linkKind: w.link_kind as Entry['linkKind'], linkId: w.link_id, adjustmentReason: w.adjustment_reason as Entry['adjustmentReason'],
  cashDelta: w.cash_delta_kobo, floatDelta: w.float_delta_kobo,
  customerPhone: w.customer_phone, reference: w.reference, note: w.note, createdAt: w.created_at, synced: 1,
  posId: w.pos_id,
});
const cardToWire = (c: RateCard, updatedAt: string): WireRateCard => ({
  kind: c.kind, default_charge_method: c.defaultChargeMethod, updated_at: updatedAt,
  bands: c.bands.map((b) => ({ min_kobo: b.min, max_kobo: b.max, charge_kobo: b.charge })),
});
const cardFromWire = (w: WireRateCard): RateCard => ({
  kind: w.kind as RateCard['kind'], defaultChargeMethod: w.default_charge_method as RateCard['defaultChargeMethod'],
  bands: w.bands.map((b): Band => ({ min: b.min_kobo, max: b.max_kobo, charge: b.charge_kobo })),
});

/* ---------- Billing snapshot ---------- */

export function billingFrom(days: ApiDays): Billing {
  return {
    daysRemaining: days.days_remaining, inTrial: days.in_trial, trialEndsAt: days.trial_ends_at,
    inGrace: days.in_grace, limited: days.limited, checkedAt: new Date().toISOString(),
  };
}

export async function refreshAccount(): Promise<void> {
  const session = await getKV('session');
  if (!session) return;
  try {
    const me = await getMe(session.token);
    if (me.days) await setKV('billing', billingFrom(me.days));
  } catch (e) {
    await handleAuthError(e);
  }
}

async function handleAuthError(e: unknown) {
  // A dead session: stop backing up until the agent signs in again. Their book stays on the phone.
  if (e instanceof ApiError && e.status === 401) await deleteKV('session');
}

/* ---------- Push ---------- */

const BATCH = 500;
/** Entries in a push that hasn't answered yet. Undo must not hard-delete these (see removeEntry). */
const inFlight = new Set<string>();
export const isInFlight = (id: string) => inFlight.has(id);

let running: Promise<void> | null = null;

/** Push everything not yet backed up. Safe to call often: only one runs at a time. */
export function syncNow(): Promise<void> {
  if (!running) running = pushAll().finally(() => { running = null; });
  return running;
}

async function pushAll(): Promise<void> {
  const session = await getKV('session');
  const business = await getKV('business');
  if (!session || !business?.id) return;
  try {
    for (let round = 0; round < 50; round++) {
      const more = await pushOnce(session.token);
      if (!more) break;
    }
    // A business name changed while offline (or while the server was down).
    if (business.nameSynced === false) {
      await renameBusiness(session.token, business.name);
      const latest = await getKV('business');
      if (latest && latest.name === business.name) await setKV('business', { ...latest, nameSynced: true });
    }
    // Then bring in what other phones on this account wrote (a page started or closed, new entries).
    await pullNew(session.token);
    const state = (await getKV('sync')) ?? { cursor: 0, lastSyncedAt: null };
    await setKV('sync', { ...state, lastSyncedAt: new Date().toISOString() });
    await refreshAccount();
  } catch (e) {
    await handleAuthError(e); // offline or server trouble: try again on the next tick
  }
}

/** One batch. Returns true when there is more to send. */
async function pushOnce(token: string): Promise<boolean> {
  const days = await db.days.where('synced').equals(0).toArray();
  const entries = await db.entries.where('synced').equals(0).limit(BATCH).toArray();
  const stored = await getKV('rateCards');
  const cards = stored && stored.synced === 0 ? stored : null;
  if (!days.length && !entries.length && !cards) return false;

  entries.forEach((e) => inFlight.add(e.id));
  let res: PushResult;
  try {
    res = await api<PushResult>('/v1/sync/push', {
      token,
      body: {
        days: days.map(dayToWire),
        entries: entries.map(entryToWire),
        rate_cards: cards ? cards.cards.map((c) => cardToWire(c, cards.updatedAt)) : [],
      },
    });
  } finally {
    entries.forEach((e) => inFlight.delete(e.id));
  }

  const rejected = new Map((res.rejected ?? []).map((r) => [r.id, r.code]));
  const accepted = new Set([...res.accepted.days, ...res.accepted.entries]);
  let limited = false;

  await db.transaction('rw', db.days, db.entries, db.kv, async () => {
    for (const d of days) {
      const now = await db.days.get(d.id);
      // Only mark it backed up if it hasn't changed since we sent it (e.g. closed meanwhile).
      if (!now || now.updatedAt !== d.updatedAt) continue;
      if (accepted.has(d.id)) await db.days.update(d.id, { synced: 1 });
      else if (rejected.has(d.id) && rejected.get(d.id) !== 'limited_mode') await db.days.update(d.id, { synced: 2 });
    }
    for (const e of entries) {
      const code = rejected.get(e.id);
      if (code === 'limited_mode') { limited = true; continue; } // retried once days are bought
      // modify() only touches rows that still exist, so an undo during the push stays undone.
      if (accepted.has(e.id)) await db.entries.where('id').equals(e.id).modify({ synced: 1 });
      else if (code) await db.entries.where('id').equals(e.id).modify({ synced: 2 });
    }
    if (cards && res.accepted.rate_cards > 0) {
      const latest = await getKV('rateCards');
      if (latest && latest.updatedAt === cards.updatedAt) await setKV('rateCards', { ...latest, synced: 1 });
    }
  });

  if (limited) {
    const b = await getKV('billing');
    if (b) await setKV('billing', { ...b, limited: true });
    return false; // nothing more will go through until the agent buys days
  }
  return entries.length === BATCH;
}

/* ---------- Pull: restore on a new phone, and keep several phones on one account in step ---------- */

/** Brings back everything the server has. Used when an agent signs in on a phone with no book. */
export async function restoreAll(token: string): Promise<{ days: number }> {
  return pullFrom(token, 0);
}

/** What changed on the server since the last pull. */
async function pullNew(token: string): Promise<void> {
  const state = await getKV('sync');
  await pullFrom(token, state?.cursor ?? 0);
}

async function pullFrom(token: string, start: number): Promise<{ days: number }> {
  let since = start;
  let days = 0;
  for (let round = 0; round < 1000; round++) {
    const res = await api<PullResult>(`/v1/sync/pull?since=${since}`, { token });
    await db.transaction('rw', db.days, db.entries, db.kv, async () => {
      // Save the POS list in the same step as the pages, so no screen sees pages without their POS names.
      const newest = res.days.filter((d) => d.pos?.length).sort((x, y) => y.page_no - x.page_no)[0];
      const business = await getKV('business');
      if (newest?.pos && business) {
        const fromServer = newest.pos.map((p) => ({ id: p.id, provider: p.provider as NonNullable<typeof business.pos>[number]['provider'], name: p.name ?? undefined }));
        // Keep a POS added on this phone that no page has used yet.
        const onlyHere = (business.pos ?? []).filter((p) => !fromServer.some((q) => q.id === p.id));
        await setKV('business', { ...business, pos: [...fromServer, ...onlyHere] });
      }
      // A change on this phone that hasn't gone up yet wins over the server's copy; it is pushed next.
      const localDays = await db.days.bulkGet(res.days.map((d) => d.id));
      // (A refused one (2) takes the server's copy: e.g. the other phone closed that page first.)
      await db.days.bulkPut(res.days.map(dayFromWire).filter((_, i) => !localDays[i] || localDays[i]!.synced !== 0));
      // Entries never change once written, so only new ones are added.
      const localEntries = await db.entries.bulkGet(res.entries.map((e) => e.id));
      await db.entries.bulkPut(res.entries.map(entryFromWire).filter((_, i) => !localEntries[i]));
      const localCards = await getKV('rateCards');
      if (res.rate_cards.length && localCards?.synced !== 0) {
        const latest = res.rate_cards.reduce((a, b) => (a.updated_at > b.updated_at ? a : b)).updated_at;
        const kinds = new Map(res.rate_cards.map((c) => [c.kind, cardFromWire(c)]));
        await setKV('rateCards', { cards: [...kinds.values()], updatedAt: latest, synced: 1 });
      }
    });
    days += res.days.length;
    since = res.cursor;
    if (!res.more) break;
  }
  const state = await getKV('sync');
  await setKV('sync', { cursor: since, lastSyncedAt: state?.lastSyncedAt ?? new Date().toISOString() });
  return { days };
}

/* ---------- Background loop ---------- */

/**
 * Starts backing up and pulling: now, whenever the phone comes online or the app is opened again, every 20 seconds, and a few seconds after
 * each change (after the 5-second Undo window, so most undone entries never leave the phone).
 */
export function startSync(): () => void {
  let timer: number | undefined;
  const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void syncNow(), 6000); };
  const sub = liveQuery(async () => (await db.entries.where('synced').equals(0).count()) + (await db.days.where('synced').equals(0).count()))
    .subscribe({ next: (n) => { if (n > 0) soon(); } });
  const onOnline = () => void syncNow();
  // Coming back to the app (another phone may have written meanwhile).
  const onVisible = () => { if (document.visibilityState === 'visible') void syncNow(); };
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  const every = window.setInterval(() => void syncNow(), 20_000);
  void retryRefused().then(() => syncNow());
  void refreshAccount();
  return () => {
    sub.unsubscribe();
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisible);
    window.clearInterval(every);
    window.clearTimeout(timer);
  };
}

export type { Day };

/** Entries and pages on this phone that the server doesn't have yet. */
export async function unsyncedCount(): Promise<number> {
  // Refused rows (2) count too: they are on this phone only, so signing out would lose them.
  return (await db.entries.where('synced').anyOf(0, 2).count()) + (await db.days.where('synced').anyOf(0, 2).count());
}

/**
 * Rows the server refused get another try each time the app opens: a refusal can come from a server
 * rule that has since changed (e.g. one page per date), and the phone is the source of truth.
 */
async function retryRefused(): Promise<void> {
  await db.transaction('rw', db.days, db.entries, async () => {
    await db.days.where('synced').equals(2).modify({ synced: 0 });
    await db.entries.where('synced').equals(2).modify({ synced: 0 });
  });
}
