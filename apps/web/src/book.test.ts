import { beforeEach, describe, expect, it } from 'vitest';
import { defaultRateCards, expectedFloats, naira, openPending, summarizeDay } from '@ledjah/ledger';
import { db } from './db';
import {
  accountForGap,
  addEntry,
  bookFor,
  closeDay,
  completeSetup,
  openDay,
  removeEntry,
  reversePending,
  settlePending,
  startDay,
  suggestedOpening,
  addPos,
  removePos,
  type NewEntry,
} from './book';

const base = { charge: 0, fee: 0, chargeMethod: 'cash' as const, chargeCustom: false, status: 'done' as const };

async function setup() {
  await completeSetup({
    business: { name: 'Chinedu POS', provider: 'moniepoint' },
    cards: defaultRateCards(),
    openingCash: naira(50_000),
    openingFloats: { main: naira(100_000) },
  });
  return (await openDay())!;
}

async function summary(dayId: string) {
  const day = (await db.days.get(dayId))!;
  return summarizeDay(day, await bookFor(dayId));
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

describe('book', () => {
  it('starts page 1 from setup and logs the PRD worked example', async () => {
    const day = await setup();
    expect(day.pageNo).toBe(1);
    await addEntry({ ...base, dayId: day.id, type: 'withdrawal', amount: naira(10_000), charge: naira(200), fee: naira(50) });
    await addEntry({ ...base, dayId: day.id, type: 'transfer', amount: naira(20_000), charge: naira(300), fee: naira(20) });
    const s = await summary(day.id);
    expect([s.expectedCash, s.expectedFloat, s.profit]).toEqual([naira(60_500), naira(89_930), naira(430)]);
  });

  it('undo deletes an unsent entry but voids one the server has seen', async () => {
    const day = await setup();
    const entry: NewEntry = { ...base, dayId: day.id, type: 'deposit', amount: naira(5_000), charge: naira(100) };
    const a = await addEntry(entry);
    await removeEntry(a);
    expect(await db.entries.count()).toBe(0);

    const b = await addEntry(entry);
    await db.entries.update(b, { synced: 1 });
    await removeEntry(b);
    expect(await db.entries.count()).toBe(2); // original + voids marker
    expect((await summary(day.id)).expectedCash).toBe(naira(50_000));
  });

  it('settles a pending withdrawal on a later page without taking cash twice', async () => {
    const d1 = await setup();
    const p = await addEntry({
      ...base, dayId: d1.id, type: 'withdrawal', amount: naira(6_000), charge: naira(150), status: 'pending', customerPhone: '08034567890',
    });
    // Agent paid out anyway; at closing they say "A transaction is pending".
    await accountForGap({ dayId: d1.id, side: 'cash', gap: -naira(5_850), reason: 'pending_cash', linkId: p });
    const s1 = await summary(d1.id);
    await closeDay(d1.id, { cash: s1.expectedCash, floats: { main: s1.expectedFloat } });

    expect(await suggestedOpening()).toEqual({ cash: naira(44_150), floats: { main: naira(100_000) } });
    const d2 = await startDay((await suggestedOpening())!);
    expect(d2.pageNo).toBe(2);

    await settlePending(p, d2.id);
    const s2 = await summary(d2.id);
    expect(s2.expectedCash).toBe(naira(44_150)); // no second payout
    expect(s2.expectedFloat).toBe(naira(106_000));
    expect(s2.profit).toBe(naira(150));
    expect(openPending(await bookFor(d2.id))).toEqual([]);
  });

  it('reversing a pending entry closes it with no balance change', async () => {
    const day = await setup();
    const p = await addEntry({ ...base, dayId: day.id, type: 'withdrawal', amount: naira(3_000), status: 'pending' });
    await reversePending(p, day.id);
    expect(openPending(await bookFor(day.id))).toEqual([]);
    expect((await summary(day.id)).expectedCash).toBe(naira(50_000));
  });

  it('allows only one open page', async () => {
    const day = await setup();
    const again = await startDay({ cash: 0, floats: {} });
    expect(again.id).toBe(day.id);
  });

  it('keeps each POS separate and adds a POS mid-day', async () => {
    await completeSetup({
      business: { name: 'Two POS', provider: 'moniepoint', pos: [{ id: 'moniepoint', provider: 'moniepoint' }, { id: 'opay', provider: 'opay' }] },
      cards: defaultRateCards(),
      openingCash: naira(50_000),
      openingFloats: { moniepoint: naira(100_000), opay: naira(40_000) },
    });
    const day = (await openDay())!;
    expect(day.openingFloat).toBe(naira(140_000));
    await addEntry({ ...base, dayId: day.id, type: 'withdrawal', amount: naira(10_000), charge: naira(200), posId: 'opay' });
    const book = await bookFor(day.id);
    expect(expectedFloats((await db.days.get(day.id))!, book)).toEqual({ moniepoint: naira(100_000), opay: naira(50_000) });

    await addPos({ id: 'palmpay', provider: 'palmpay' }, naira(5_000));
    const after = (await db.days.get(day.id))!;
    expect(after.pos?.map((p) => p.id)).toEqual(['moniepoint', 'opay', 'palmpay']);
    expect(after.openingFloat).toBe(naira(145_000));
    expect(await removePos('opay')).toBe(false); // used in an entry
    expect(await removePos('palmpay')).toBe(true);

    await closeDay(day.id, { cash: naira(40_200), floats: { moniepoint: naira(100_000), opay: naira(50_000) } });
    expect(await suggestedOpening()).toEqual({ cash: naira(40_200), floats: { moniepoint: naira(100_000), opay: naira(50_000) } });
  });

  it('keeps the balance of a POS added between pages for the next page', async () => {
    const day = await setup();
    await closeDay(day.id, { cash: naira(50_000), floats: { main: naira(100_000) } });
    await addPos({ id: 'opay', provider: 'opay' }, naira(25_000));
    expect(await suggestedOpening()).toEqual({ cash: naira(50_000), floats: { main: naira(100_000), opay: naira(25_000) } });
    const next = await startDay((await suggestedOpening())!);
    expect(next.pos?.find((p) => p.id === 'opay')?.opening).toBe(naira(25_000));
    expect(next.openingFloat).toBe(naira(125_000));
  });
});
