import Dexie, { type Table } from 'dexie';
import type { Day, Entry, Kobo, RateCard } from '@ledjah/ledger';

/** 0 = not yet sent to the server. Numbers, not booleans, so Dexie can index it. */
export type SyncFlag = 0 | 1;

export type StoredEntry = Entry & { synced: SyncFlag };
export type StoredDay = Day & { synced: SyncFlag; updatedAt: string };

export type Provider = 'moniepoint' | 'opay' | 'palmpay' | 'other';

export interface Business {
  name: string;
  provider: Provider;
  providerOther?: string;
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
  float: Kobo | null;
}

export interface KV {
  business: Business;
  rateCards: StoredRateCards;
  closing: ClosingDraft;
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
