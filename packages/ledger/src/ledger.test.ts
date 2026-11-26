import { describe, expect, it } from 'vitest';
import {
  adjustmentFor,
  carryOver,
  chargeFor,
  chargeForEntry,
  DEFAULT_BANDS,
  defaultRateCards,
  effectOf,
  formatNaira,
  naira,
  nextPageNo,
  openPending,
  parseNairaDigits,
  settlementFor,
  suggestCauses,
  summarizeDay,
  variance,
  dayPos, expectedFloats, isPosBalanced, MAIN_POS, posVariance,
  type Day,
  type Entry,
} from './index';

let seq = 0;
const t0 = Date.parse('2026-11-23T08:00:00Z');
function entry(p: Partial<Entry> & Pick<Entry, 'type' | 'amount'>, minutes = seq): Entry {
  seq += 1;
  return {
    id: p.id ?? `e${seq}`,
    dayId: p.dayId ?? 'd1',
    charge: 0,
    fee: 0,
    chargeMethod: 'cash',
    chargeCustom: false,
    status: 'done',
    createdAt: new Date(t0 + minutes * 60_000).toISOString(),
    ...p,
  };
}

const day: Day = {
  id: 'd1',
  pageNo: 214,
  date: '2026-11-23',
  openingCash: naira(50_000),
  openingFloat: naira(100_000),
  closingCash: null,
  closingFloat: null,
  closedAt: null,
};

describe('money', () => {
  it('formats naira with grouping, sign and kobo only when present', () => {
    expect(formatNaira(naira(1500))).toBe('₦1,500');
    expect(formatNaira(-naira(250))).toBe('−₦250');
    expect(formatNaira(1250)).toBe('₦12.50');
    expect(formatNaira(naira(5), { sign: true })).toBe('+₦5');
  });
  it('parses number-pad digits to kobo', () => {
    expect(parseNairaDigits('6000')).toBe(600_000);
    expect(parseNairaDigits('')).toBe(0);
  });
});

describe('charges', () => {
  it('looks up the default table, edges included', () => {
    expect(chargeFor(DEFAULT_BANDS, naira(1))).toBe(naira(100));
    expect(chargeFor(DEFAULT_BANDS, naira(5_000))).toBe(naira(100));
    expect(chargeFor(DEFAULT_BANDS, naira(5_001))).toBe(naira(150));
    expect(chargeFor(DEFAULT_BANDS, naira(6_000))).toBe(naira(150));
    expect(chargeFor(DEFAULT_BANDS, naira(100_000))).toBe(naira(1_000));
  });
  it('fills the gap between bands with the lower band', () => {
    expect(chargeFor(DEFAULT_BANDS, naira(9_999) + 50)).toBe(naira(150));
  });
  it('has no default above ₦100,000 or for zero', () => {
    expect(chargeFor(DEFAULT_BANDS, naira(100_001))).toBeNull();
    expect(chargeFor(DEFAULT_BANDS, 0)).toBeNull();
  });
  it('picks the table by entry type', () => {
    const cards = defaultRateCards();
    cards[1]!.bands[0]!.charge = naira(80); // agent edited transfers only
    expect(chargeForEntry(cards, 'withdrawal', naira(3_000))).toBe(naira(100));
    expect(chargeForEntry(cards, 'deposit', naira(3_000))).toBe(naira(80));
    expect(chargeForEntry(cards, 'bill', naira(3_000))).toBe(0);
    expect(chargeForEntry(cards, 'expense', naira(3_000))).toBeNull();
  });
});

describe('balance rules (PRD table)', () => {
  const a = naira(10_000);
  const c = naira(200);
  const f = naira(50);
  it.each([
    ['withdrawal, charge in cash', entry({ type: 'withdrawal', amount: a, charge: c, fee: f }), -a + c, a - f, c - f],
    ['withdrawal, charge on swipe', entry({ type: 'withdrawal', amount: a, charge: c, fee: f, chargeMethod: 'swipe' }), -a, a + c - f, c - f],
    ['transfer, all in cash', entry({ type: 'transfer', amount: a, charge: c, fee: f }), a + c, -a - f, c - f],
    ['transfer, all by transfer/card', entry({ type: 'transfer', amount: a, charge: c, fee: f, paidWith: 'swipe', chargeMethod: 'swipe' }), 0, c - f, c - f],
    ['transfer, money in cash, charge by transfer', entry({ type: 'transfer', amount: a, charge: c, fee: f, paidWith: 'cash', chargeMethod: 'swipe' }), a, -a + c - f, c - f],
    ['transfer, money by card, charge in cash', entry({ type: 'transfer', amount: a, charge: c, fee: f, paidWith: 'swipe', chargeMethod: 'cash' }), c, -f, c - f],
    ['deposit', entry({ type: 'deposit', amount: a, charge: c, fee: f }), a + c, -a - f, c - f],
    ['bill', entry({ type: 'bill', amount: a, charge: c }), a + c, -a, c],
    ['cash to POS', entry({ type: 'move_to_float', amount: a, fee: f }), -a, a - f, -f],
    ['POS to cash', entry({ type: 'move_to_cash', amount: a, fee: f }), a, -a - f, -f],
    ['expense', entry({ type: 'expense', amount: a }), -a, 0, -a],
    ['pending', entry({ type: 'withdrawal', amount: a, charge: c, status: 'pending' }), 0, 0, 0],
  ])('%s', (_name, e, cash, float, profit) => {
    expect(effectOf(e)).toEqual({ cash, float, profit });
  });
});

describe('summarizeDay', () => {
  it('matches the PRD worked example', () => {
    const entries = [
      entry({ type: 'withdrawal', amount: naira(10_000), charge: naira(200), fee: naira(50) }),
      entry({ type: 'transfer', amount: naira(20_000), charge: naira(300), fee: naira(20) }),
    ];
    const s = summarizeDay(day, entries);
    expect(s.expectedCash).toBe(naira(60_500));
    expect(s.expectedFloat).toBe(naira(89_930));
    expect(s.profit).toBe(naira(430));
    expect(s.charges).toBe(naira(500));
    expect(s.fees).toBe(naira(70));
    expect(s.count).toBe(2);
  });

  it('ignores voided and corrected entries, counts the correction', () => {
    const wrong = entry({ type: 'withdrawal', amount: naira(5_000), charge: naira(100) });
    const undo = entry({ type: 'reversal', amount: 0, linkKind: 'voids', linkId: wrong.id });
    const typo = entry({ type: 'transfer', amount: naira(2_000), charge: naira(100) });
    const fixed = entry({ type: 'transfer', amount: naira(20_000), charge: naira(300), linkKind: 'corrects', linkId: typo.id });
    const s = summarizeDay(day, [wrong, undo, typo, fixed]);
    expect(s.expectedCash).toBe(naira(50_000 + 20_300));
    expect(s.count).toBe(1);
  });

  it('applies a settled pending entry on the day it is settled', () => {
    const p = entry({ type: 'withdrawal', amount: naira(6_000), charge: naira(150), status: 'pending', dayId: 'd0' });
    const settled = entry({ ...p, id: 'settle1', dayId: 'd1', status: 'done', linkKind: 'settles', linkId: p.id });
    const s = summarizeDay(day, [p, settled]);
    expect(s.expectedCash).toBe(naira(50_000 - 6_000 + 150));
    expect(openPending([p, settled])).toEqual([]);
  });

  it('keeps reversed pending out of the books and out of the open list', () => {
    const p = entry({ type: 'withdrawal', amount: naira(6_000), status: 'pending' });
    const rev = entry({ type: 'reversal', amount: 0, linkKind: 'reverses', linkId: p.id });
    expect(summarizeDay(day, [p, rev]).expectedCash).toBe(day.openingCash);
    expect(openPending([p, rev])).toEqual([]);
    expect(openPending([p]).map((e) => e.id)).toEqual([p.id]);
  });

  it('treats adjustments by reason: fees and expenses cost profit, personal and unknown do not', () => {
    const fees = entry({ ...adjustmentFor('float', -naira(300), 'pos_fees') });
    const personal = entry({ ...adjustmentFor('cash', -naira(1_000), 'personal') });
    const unknown = entry({ ...adjustmentFor('cash', -naira(500), 'unknown') });
    const s = summarizeDay(day, [fees, personal, unknown]);
    expect(s.expectedFloat).toBe(naira(100_000 - 300));
    expect(s.expectedCash).toBe(naira(50_000 - 1_500));
    expect(s.profit).toBe(-naira(300));
    expect(s.fees).toBe(naira(300));
    expect(s.missing).toBe(naira(500));
    expect(s.count).toBe(0);
  });

  it('balances exactly after accounting for each gap', () => {
    const s0 = summarizeDay(day, []);
    const v = variance(s0, naira(49_000), naira(99_800));
    const adj = [
      entry({ ...adjustmentFor('cash', v.cash, 'personal') }),
      entry({ ...adjustmentFor('float', v.float, 'pos_fees') }),
    ];
    expect(variance(summarizeDay(day, adj), naira(49_000), naira(99_800))).toEqual({ cash: 0, float: 0 });
  });
});

describe('suggestCauses', () => {
  const cards = defaultRateCards();
  const base = { cards, openPending: [] as Entry[], dayEntries: [] as Entry[] };

  it('spots an unlogged ₦5,000 withdrawal (charge in cash) from a mirrored gap', () => {
    const v = { cash: -naira(5_000) + naira(100), float: naira(5_000) };
    expect(suggestCauses({ ...base, variance: v })).toContainEqual({
      kind: 'unlogged', type: 'withdrawal', amount: naira(5_000), charge: naira(100), chargeMethod: 'cash',
    });
  });

  it('still spots it when the provider took a small fee from the POS side', () => {
    const v = { cash: -naira(4_900), float: naira(5_000) - naira(25) };
    expect(suggestCauses({ ...base, variance: v })[0]).toMatchObject({ kind: 'unlogged', amount: naira(5_000) });
  });

  it('spots an unlogged withdrawal with the charge on the swipe', () => {
    const v = { cash: -naira(20_000), float: naira(20_300) };
    expect(suggestCauses({ ...base, variance: v })).toContainEqual({
      kind: 'unlogged', type: 'withdrawal', amount: naira(20_000), charge: naira(300), chargeMethod: 'swipe',
    });
  });

  it('spots an unlogged transfer', () => {
    const v = { cash: naira(10_200), float: -naira(10_000) };
    expect(suggestCauses({ ...base, variance: v })).toContainEqual({
      kind: 'unlogged', type: 'transfer', amount: naira(10_000), charge: naira(200), chargeMethod: 'cash',
    });
  });

  it('matches a pending withdrawal the agent already paid out', () => {
    const p = entry({ type: 'withdrawal', amount: naira(8_000), charge: naira(150), status: 'pending' });
    const v = { cash: -naira(8_000) + naira(150), float: 0 };
    expect(suggestCauses({ ...base, openPending: [p], variance: v })).toEqual([
      { kind: 'pending', entryId: p.id, amount: naira(8_000), explains: 'cash_given' },
    ]);
  });

  it('flags a duplicate entry when removing it closes the gap', () => {
    const first = entry({ type: 'transfer', amount: naira(3_000), charge: naira(100) }, 600);
    const dup = entry({ type: 'transfer', amount: naira(3_000), charge: naira(100) }, 601);
    const v = { cash: -naira(3_100), float: naira(3_000) };
    expect(suggestCauses({ ...base, dayEntries: [first, dup], variance: v })).toContainEqual({
      kind: 'duplicate', entryId: dup.id, amount: naira(3_000),
    });
  });

  it('does not flag entries more than two minutes apart as duplicates', () => {
    const first = entry({ type: 'deposit', amount: naira(3_000), charge: naira(100) }, 700);
    const later = entry({ type: 'deposit', amount: naira(3_000), charge: naira(100) }, 705);
    const v = { cash: -naira(3_100), float: naira(3_000) };
    const s = suggestCauses({ ...base, dayEntries: [first, later], variance: v });
    expect(s.some((x) => x.kind === 'duplicate')).toBe(false);
  });

  it('suggests nothing when the book balances', () => {
    expect(suggestCauses({ ...base, variance: { cash: 0, float: 0 } })).toEqual([]);
  });
});

describe('settlementFor', () => {
  it('settles a plain pending entry as a done copy', () => {
    const p = entry({ type: 'withdrawal', amount: naira(6_000), charge: naira(150), status: 'pending' });
    const [copy, ...rest] = settlementFor(p, [p]);
    expect(copy).toMatchObject({ type: 'withdrawal', amount: naira(6_000), status: 'done', linkKind: 'settles', linkId: p.id });
    expect(rest).toEqual([]);
  });

  it('takes cash only once when it was paid out before the money came in', () => {
    const p = entry({ type: 'withdrawal', amount: naira(6_000), charge: naira(150), status: 'pending', dayId: 'd0' });
    const paid = entry({ dayId: 'd0', ...adjustmentFor('cash', -naira(5_850), 'pending_cash'), linkId: p.id });
    const settle = settlementFor(p, [p, paid]).map((e, i) => ({ ...e, id: `s${i}`, dayId: 'd1', createdAt: '2026-11-24T09:00:00Z' }));
    const s = summarizeDay(day, [p, paid, ...settle]);
    expect(s.expectedCash).toBe(day.openingCash); // cash left yesterday, not again today
    expect(s.expectedFloat).toBe(naira(100_000 + 6_000)); // the money arrived today
    expect(s.profit).toBe(naira(150));
    expect(summarizeDay({ ...day, id: 'd0' }, [p, paid, ...settle]).profit).toBe(0);
  });
});

describe('pages', () => {
  it('carries over yesterday’s counted closing and numbers the next page', () => {
    const closed: Day = { ...day, closingCash: naira(91_500), closingFloat: naira(40_000), closedAt: '2026-11-23T20:00:00Z' };
    expect(carryOver(closed)).toEqual({ cash: naira(91_500), float: naira(40_000), floats: { main: naira(40_000) } });
    expect(carryOver(day)).toBeNull();
    expect(nextPageNo(closed)).toBe(215);
    expect(nextPageNo(null)).toBe(1);
  });
});

describe('several POS on one page', () => {
  const day: Day = {
    id: 'd1', pageNo: 1, date: '2026-11-26', openingCash: naira(50_000), openingFloat: naira(150_000),
    closingCash: null, closingFloat: null, closedAt: null,
    pos: [
      { id: 'mp', provider: 'moniepoint', opening: naira(100_000), closing: null },
      { id: 'op', provider: 'opay', opening: naira(50_000), closing: null },
    ],
  };
  const e = (over: Partial<Entry>): Entry => ({
    id: Math.random().toString(36).slice(2), dayId: 'd1', type: 'withdrawal', amount: naira(10_000), charge: naira(200),
    fee: 0, chargeMethod: 'cash', chargeCustom: false, status: 'done', createdAt: '2026-11-26T10:00:00Z', ...over,
  });

  it('splits the POS balance by terminal and keeps the total', () => {
    const entries = [e({ posId: 'mp' }), e({ posId: 'op', type: 'transfer', amount: naira(20_000), charge: naira(300) })];
    const floats = expectedFloats(day, entries);
    expect(floats).toEqual({ mp: naira(110_000), op: naira(30_000) });
    expect(summarizeDay(day, entries).expectedFloat).toBe(naira(140_000));
  });

  it('puts entries with no POS on the first one', () => {
    expect(expectedFloats(day, [e({ posId: null })]).mp).toBe(naira(110_000));
    expect(expectedFloats(day, [e({ posId: 'gone' })]).mp).toBe(naira(110_000));
  });

  it('works out the gap on each POS', () => {
    const entries = [e({ posId: 'op' })];
    const v = posVariance(day, entries, naira(40_200), { mp: naira(100_000), op: naira(59_950) });
    expect(v).toEqual({ cash: 0, floats: { mp: 0, op: -5_000 } });
    expect(isPosBalanced(v)).toBe(false);
    expect(isPosBalanced(posVariance(day, entries, naira(40_200), { mp: naira(100_000), op: naira(60_000) }))).toBe(true);
  });

  it('carries each POS closing into the next page, and treats old pages as one POS', () => {
    const closed: Day = { ...day, closingCash: naira(1), closingFloat: naira(30), closedAt: 'x',
      pos: [{ id: 'mp', provider: 'moniepoint', opening: 0, closing: naira(10) }, { id: 'op', provider: 'opay', opening: 0, closing: naira(20) }] };
    expect(carryOver(closed)?.floats).toEqual({ mp: naira(10), op: naira(20) });
    const old: Day = { ...day, pos: undefined, closingCash: naira(1), closingFloat: naira(7), closedAt: 'x' };
    expect(dayPos(old)).toHaveLength(1);
    expect(carryOver(old)?.floats).toEqual({ [MAIN_POS]: naira(7) });
  });
});
