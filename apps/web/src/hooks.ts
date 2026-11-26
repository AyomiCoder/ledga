import { useLiveQuery } from 'dexie-react-hooks';
import { defaultRateCards, openPending, summarizeDay, type DaySummary, type Entry, type RateCard } from '@ledjah/ledger';
import { bookFor, latestDay } from './book';
import { db, getKV, type Billing, type Business, type Session, type StoredDay } from './db';

/** undefined while loading; null when there is none. */
export function useBusiness(): Business | null | undefined {
  return useLiveQuery(async () => (await getKV('business')) ?? null, []);
}

export function useRateCards(): RateCard[] | undefined {
  return useLiveQuery(async () => (await getKV('rateCards'))?.cards ?? defaultRateCards(), []);
}

export function useLatestDay(): StoredDay | null | undefined {
  return useLiveQuery(async () => (await latestDay()) ?? null, []);
}

export interface Book {
  day: StoredDay;
  entries: Entry[];
  summary: DaySummary;
  pending: Entry[];
}

/** A page with everything worked out from its entries. */
export function useBook(dayId: string | undefined): Book | undefined {
  return useLiveQuery(async () => {
    if (!dayId) return undefined;
    const day = await db.days.get(dayId);
    if (!day) return undefined;
    const entries = await bookFor(dayId);
    return { day, entries, summary: summarizeDay(day, entries), pending: openPending(entries) };
  }, [dayId]);
}

/** Open pending items across all pages, oldest first. */
export function useOpenPending(): Entry[] | undefined {
  return useLiveQuery(async () => {
    const [pending, linking] = await Promise.all([
      db.entries.where('status').equals('pending').toArray(),
      db.entries.where('linkId').notEqual('').toArray(),
    ]);
    return openPending([...pending, ...linking]);
  }, []);
}

export function useSession(): Session | null | undefined {
  return useLiveQuery(async () => (await getKV('session')) ?? null, []);
}

/** The last billing state from the server; null when not signed in or never checked. */
export function useBilling(): Billing | null | undefined {
  return useLiveQuery(async () => ((await getKV('session')) ? (await getKV('billing')) ?? null : null), []);
}
