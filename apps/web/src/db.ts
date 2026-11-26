import Dexie, { type Table } from 'dexie';
import type { Day, Entry, Kobo, RateCard } from '@ledjah/ledger';

/**
 * 0 = not yet sent to the server, 1 = the server has it, 2 = the server refused it (kept on the phone, not retried).
 * Numbers, not booleans, so Dexie can index it.
 */
export type SyncFlag = 0 | 1 | 2;

export type StoredEntry = Entry & { synced: SyncFlag };
export type StoredDay = Day & { synced: SyncFlag; updatedAt: string };

export type Provider = 'moniepoint' | 'opay' | 'palmpay' | 'other';

/** One POS terminal/wallet the agent uses. Ids are short and stable ("moniepoint", "opay-2"). */
export interface PosAccount {
  id: string;
  provider: Provider;
  name?: string; // for "other"
}

export interface Business {
  id?: string; // the server's id, once created
  name: string;
  /** The first POS, kept for the server's business record. */
  provider: Provider;
  providerOther?: string;
  /** Every POS the agent uses. Missing on older installs, which had one. */
  pos?: PosAccount[];
  /** False when the name was changed on the phone but the server hasn't been told yet. */
  nameSynced?: boolean;
}

export interface StoredRateCards {
  cards: RateCard[];
  updatedAt: string;
  synced: SyncFlag;
}

/** Close-day progress, kept so the agent can leave to add a forgotten entry and come back. */
export interface ClosingDraft {
  dayId: string;
  cash: Kobo | null;
  /** Counted balance per POS id, filled one POS at a time. */
  floats: Record<string, Kobo>;
}

export type Language = 'en' | 'pcm' | 'yo' | 'ha' | 'ig';

/** Who is signed in on this phone. The token is what the API checks. */
export interface Session {
  token: string;
  phone: string; // +234…
  userId: string;
}

/** The last billing state the server told us about, so the days chip works offline. */
export interface Billing {
  daysRemaining: number;
  inTrial: boolean;
  trialEndsAt: string;
  inGrace: boolean;
  limited: boolean;
  checkedAt: string;
}

export interface SyncState {
  cursor: number;
  lastSyncedAt: string | null;
}

export interface KV {
  business: Business;
  rateCards: StoredRateCards;
  closing: ClosingDraft;
  language: Language;
  session: Session;
  billing: Billing;
  sync: SyncState;
  /** The POS used for the last entry, picked first next time. */
  lastPos: string;
  /** Balances typed for POS added while no page was open; used as their opening on the next page. */
  newPosBalances: Record<string, Kobo>;
}

export class LedjahDB extends Dexie {
  days!: Table<StoredDay, string>;
  entries!: Table<StoredEntry, string>;
  kv!: Table<{ key: string; value: unknown }, string>;

  constructor(name = 'ledjah') {
    super(name);
    this.version(1).stores({
      days: 'id, pageNo, date, synced',
      entries: 'id, dayId, status, linkId, createdAt, synced',
      kv: 'key',
    });
  }
}

export const db = new LedjahDB();

export async function getKV<K extends keyof KV>(key: K): Promise<KV[K] | undefined> {
  const row = await db.kv.get(key);
  return row?.value as KV[K] | undefined;
}

export async function setKV<K extends keyof KV>(key: K, value: KV[K]): Promise<void> {
  await db.kv.put({ key, value });
}

export async function deleteKV(key: keyof KV): Promise<void> {
  await db.kv.delete(key);
}
