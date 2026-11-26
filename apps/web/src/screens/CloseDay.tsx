import { useEffect, useState } from 'react';
import {
  expectedFloats,
  formatNaira,
  isPosBalanced,
  posOf,
  posVariance,
  suggestCauses,
  type AdjustmentReason,
  type Entry,
  type Kobo,
  type Suggestion,
} from '@ledjah/ledger';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLocation } from 'wouter';
import { accountForGap, addEntry, closeDay, removeEntry, settlePending } from '../book';
import { entryLabel, typeLabel } from '../copy';
import { t } from '../i18n';
import { deleteKV, getKV, setKV, type ClosingDraft, type StoredDay } from '../db';
import { useBook, useBusiness, useRateCards, type Book } from '../hooks';
import { namedDayPos } from '../pos';
import { AmountDisplay, buzz, Choice, Icon, NumberPad, Progress, TopBar, useAmount } from '../ui';

export function CloseDay({ day }: { day: StoredDay }) {
  const draft = useLiveQuery(async () => (await getKV('closing')) ?? null, []);
  const book = useBook(day.id);
  const business = useBusiness();
  const [, navigate] = useLocation();

  // A draft from an older page (or an older app version) is stale.
  useEffect(() => {
    if (draft && (draft.dayId !== day.id || !draft.floats)) void deleteKV('closing');
  }, [draft, day.id]);

  if (draft === undefined || !book || business === undefined) return <main className="screen" />;
  const d: ClosingDraft = draft && draft.dayId === day.id && draft.floats ? draft : { dayId: day.id, cash: null, floats: {} };
  const save = (next: Partial<ClosingDraft>) => setKV('closing', { ...d, ...next });
  const pos = namedDayPos(day, business);
  const steps = 1 + pos.length;

  if (d.cash === null) {
    return (
      <CountStep key="cash" step={1} of={steps} title={t('How much cash do you have?')} sub={t('Count all the cash at your stand and type the total.')}
        onBack={() => { void deleteKV('closing'); navigate('/'); }}
        onDone={(k) => save({ cash: k })} />
    );
  }
  const nextIdx = pos.findIndex((p) => d.floats[p.id] === undefined);
  if (nextIdx >= 0) {
    const p = pos[nextIdx]!;
    const prev = pos[nextIdx - 1];
    return (
      <CountStep key={p.id} step={2 + nextIdx} of={steps}
        title={pos.length > 1 ? t("What's your {provider} balance?", { provider: p.label }) : t("What's your POS balance?")}
        sub={t('Check the balance on your {provider} app and type it.', { provider: p.label })}
        onBack={() => {
          if (!prev) { save({ cash: null }); return; }
          const { [prev.id]: _drop, ...rest } = d.floats;
          save({ floats: rest });
        }}
        onDone={(k) => save({ floats: { ...d.floats, [p.id]: k } })} />
    );
  }

  const v = posVariance(day, book.entries, d.cash, d.floats);
  if (isPosBalanced(v)) {
    return (
      <Balanced book={book} onSign={async () => {
        await closeDay(day.id, { cash: d.cash!, floats: d.floats });
        await deleteKV('closing');
        buzz();
        navigate(`/history/${day.id}?share=1`); // straight to sharing the day book
      }} />
    );
  }
  const lastPos = pos[pos.length - 1]!;
  return (
    <AccountForIt book={book} pos={pos} actual={{ cash: d.cash, floats: d.floats }}
      onBack={() => { const { [lastPos.id]: _drop, ...rest } = d.floats; save({ floats: rest }); }} />
  );
}

function CountStep(props: { step: number; of: number; title: string; sub: string; onBack: () => void; onDone: (k: Kobo) => void }) {
  const amount = useAmount();
  return (
    <main className="screen">
      <TopBar onBack={props.onBack} />
      <Progress step={props.step} of={props.of} />
      <div className="intro"><h1 className="title">{props.title}</h1><p className="sub">{props.sub}</p></div>
      <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 96 }}><AmountDisplay kobo={amount.kobo} /></div>
      <NumberPad onPress={amount.press} />
      <div className="actions"><button type="button" className="btn" onClick={() => props.onDone(amount.kobo)}>{t('Continue')}</button></div>
    </main>
  );
}

type Option =
  | { id: 'unlogged'; s: Extract<Suggestion, { kind: 'unlogged' }> }
  | { id: 'duplicate'; s: Extract<Suggestion, { kind: 'duplicate' }> }
  | { id: 'forgot' }
  | { id: 'pending' }
  | { id: 'reason'; reason: AdjustmentReason; title: string; desc: string };

type NamedPos = ReturnType<typeof namedDayPos>[number];

function AccountForIt({ book, pos, actual, onBack }: {
  book: Book; pos: NamedPos[]; actual: { cash: Kobo; floats: Record<string, Kobo> }; onBack: () => void;
}) {
  const cards = useRateCards();
  const [, navigate] = useLocation();
  const day = book.day;
  const pv = posVariance(day, book.entries, actual.cash, actual.floats);
  const expected = expectedFloats(day, book.entries);
  // Fix one gap at a time: cash first, then each POS. A missing withdrawal or transfer shows up as
  // cash and one POS moving opposite ways, so the hints look at cash together with the POS most off.
  const posGapId = pos.find((p) => pv.floats[p.id] !== 0)?.id;
  const side: 'cash' | 'float' = pv.cash !== 0 ? 'cash' : 'float';
  const pairPos = side === 'float' ? posGapId! : [...pos].sort((a, b) => Math.abs(pv.floats[b.id] ?? 0) - Math.abs(pv.floats[a.id] ?? 0))[0]!.id;
  const v = { cash: pv.cash, float: pv.floats[pairPos] ?? 0 };
  const gap = side === 'cash' ? pv.cash : v.float;
  const short = gap < 0;
  const dayEntries = book.entries.filter((e) => e.dayId === day.id && posOf(day, e) === pairPos);
  const pendingHere = book.pending.filter((e) => posOf(day, e) === pairPos);
  const suggestions = cards ? suggestCauses({ variance: v, cards, openPending: pendingHere, dayEntries }) : [];
  const pendingHint = suggestions.find((s): s is Extract<Suggestion, { kind: 'pending' }> => s.kind === 'pending');

  const options: Option[] = [];
  const unlogged = suggestions.find((s): s is Extract<Suggestion, { kind: 'unlogged' }> => s.kind === 'unlogged');
  options.push(unlogged ? { id: 'unlogged', s: unlogged } : { id: 'forgot' });
  const dup = suggestions.find((s): s is Extract<Suggestion, { kind: 'duplicate' }> => s.kind === 'duplicate');
  if (dup) options.push({ id: 'duplicate', s: dup });
  const pendingFits = pendingHere.length > 0 && ((side === 'cash' && short) || (side === 'float' && !short));
  if (pendingFits) options.push({ id: 'pending' });
  if (short && side === 'float') options.push({ id: 'reason', reason: 'pos_fees', title: t('POS fees'), desc: t('Saved as fees for today') });
  if (short && side === 'cash') {
    options.push({ id: 'reason', reason: 'personal', title: t('I took it out for myself'), desc: t('Not counted against your profit') });
    options.push({ id: 'reason', reason: 'expense', title: t('I spent it on the business'), desc: t('Saved as an expense') });
  }
  options.push(short
    ? { id: 'reason', reason: 'unknown', title: t("I don't know"), desc: t('Saved as missing money') }
    : { id: 'reason', reason: 'extra', title: t("I don't know"), desc: t('Saved as extra money') });

  const likely = (o: Option) =>
    o.id === 'unlogged' || o.id === 'duplicate' || (o.id === 'pending' && !!pendingHint) ||
    (o.id === 'reason' && o.reason === 'pos_fees' && suggestions.length === 0);
  const key = (o: Option) => (o.id === 'reason' ? o.reason : o.id);

  const [picked, setPicked] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  // Re-pick the likely answer whenever the gap changes (after each fix), and once the
  // charge tables have loaded (the hints need them).
  const cardsReady = cards !== undefined;
  useEffect(() => {
    const first = options.find(likely);
    setPicked(first ? key(first) : null);
    setPendingId(pendingHint?.entryId ?? pendingHere[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.cash, v.float, side, pairPos, cardsReady, book.pending.length]);

  const chosen = options.find((o) => key(o) === picked);

  async function apply() {
    if (!chosen) return;
    const dayId = day.id;
    switch (chosen.id) {
      case 'unlogged': {
        const { type, amount, charge, chargeMethod } = chosen.s;
        await addEntry({ dayId, type, amount, charge, fee: 0, chargeMethod, chargeCustom: false, status: 'done', posId: pairPos });
        break;
      }
      case 'duplicate':
        await removeEntry(chosen.s.entryId);
        break;
      case 'forgot':
        navigate('/new?then=close');
        return;
      case 'pending': {
        const p = pendingHere.find((e) => e.id === pendingId);
        if (!p) return;
        const credited = (pendingHint?.entryId === p.id && pendingHint.explains === 'credited') || side === 'float';
        if (credited) await settlePending(p.id, dayId);
        else await accountForGap({ dayId, side: 'cash', gap: Math.max(gap, -p.amount), reason: 'pending_cash', linkId: p.id });
        break;
      }
      case 'reason':
        await accountForGap({ dayId, side, gap, reason: chosen.reason, posId: pairPos });
        break;
    }
    buzz();
  }

  return (
    <main className="screen">
      <TopBar onBack={onBack} />
      <div className="pad" style={{ paddingTop: 18 }}>
        <div className="card" style={{ padding: '6px 16px' }}>
          <GapLine label={t('Cash')} expected={book.summary.expectedCash} actual={actual.cash} gap={pv.cash} />
          {pos.map((p) => (
            <GapLine key={p.id} label={pos.length > 1 ? p.label : t('POS balance')} expected={expected[p.id] ?? 0} actual={actual.floats[p.id] ?? 0} gap={pv.floats[p.id] ?? 0} />
          ))}
        </div>
      </div>
      <div className="intro">
        <h1 className="title">{short ? t('What happened to the {amount}?', { amount: formatNaira(-gap) }) : t('Where did the extra {amount} come from?', { amount: formatNaira(gap) })}</h1>
        <p className="sub">{t('Pick the reason so your book stays right.')}</p>
      </div>
      <div role="radiogroup" aria-label={t('Reason')} className="pad stack" style={{ paddingTop: 16 }}>
        {options.map((o) => (
          <Choice key={key(o)} checked={picked === key(o)} onSelect={() => setPicked(key(o))} likely={likely(o)} {...describe(o, book)} />
        ))}
        {chosen?.id === 'pending' && pendingHere.length > 0 && (
          <div role="radiogroup" aria-label={t('Which pending transaction')} className="stack" style={{ paddingLeft: 12 }}>
            {pendingHere.map((p) => (
              <Choice key={p.id} checked={pendingId === p.id} onSelect={() => setPendingId(p.id)}
                title={`${formatNaira(p.amount)} · ${entryLabel(p)}`} desc={p.customerPhone ?? undefined} />
            ))}
          </div>
        )}
      </div>
      <div className="actions"><button type="button" className="btn" disabled={!chosen} onClick={apply}>{t('Continue')}</button></div>
    </main>
  );
}

function describe(o: Option, book: Book): { title: string; desc: string } {
  switch (o.id) {
    case 'unlogged':
      return { title: t('I forgot to write an entry'), desc: t('Add the {amount} "{type}"', { amount: formatNaira(o.s.amount), type: typeLabel(o.s.type) }) };
    case 'duplicate': {
      const e = book.entries.find((x) => x.id === o.s.entryId) as Entry | undefined;
      return { title: t('I wrote an entry twice'), desc: t('Remove the extra {amount}', { amount: formatNaira(o.s.amount) }) + (e ? ` "${entryLabel(e)}"` : '') };
    }
    case 'forgot':
      return { title: t('I forgot to write an entry'), desc: t("We'll open a new entry") };
    case 'pending':
      return { title: t('A transaction is pending'), desc: t('Pick it from your pending list') };
    case 'reason':
      return { title: o.title, desc: o.desc };
  }
}

function GapLine({ label, expected, actual, gap }: { label: string; expected: Kobo; actual: Kobo; gap: Kobo }) {
  return (
    <div className="line">
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="label">{label}</span>
        <span className="small">{t('Should be {expected} · you have {actual}', { expected: formatNaira(expected), actual: formatNaira(actual) })}</span>
      </span>
      {gap === 0 ? (
        <span className="badge badge-over">{t('Right')}</span>
      ) : (
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="value">{t(gap < 0 ? '{amount} short' : '{amount} over', { amount: formatNaira(Math.abs(gap)) })}</span>
          <span className={`badge ${gap < 0 ? 'badge-short' : 'badge-over'}`}>{gap < 0 ? t('Short') : t('Over')}</span>
        </span>
      )}
    </div>
  );
}

function Balanced({ book, onSign }: { book: Book; onSign: () => void }) {
  const s = book.summary;
  const rows: Array<[string, string, string?]> = [
    [t('Charges'), formatNaira(s.charges)],
    ...(s.fees ? [[t('POS fees'), formatNaira(-s.fees)] as [string, string]] : []),
    ...(s.expenses ? [[t('Expenses'), formatNaira(-s.expenses)] as [string, string]] : []),
    [t('Profit today'), formatNaira(s.profit), 'profit'],
    ...(s.missing ? [[t('Missing money'), formatNaira(-s.missing), 'missing'] as [string, string, string]] : []),
    [t('Entries'), String(s.count)],
    ...(book.pending.length ? [[t('Still pending'), String(book.pending.length)] as [string, string]] : []),
  ];
  return (
    <main className="screen">
      <div className="pad grow" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 22 }}>
        <span className="mark"><Icon name="check" size={30} stroke={2.4} /></span>
        <div className="stack">
          <h1 className="title-xl">{t('Page {n} is balanced', { n: book.day.pageNo })}</h1>
          <p className="sub">{t('Everything is accounted for. Tomorrow starts with what you have now.')}</p>
        </div>
        <div className="card card-pad">
          {rows.map(([k, val, kind]) => (
            <div className="line" key={k}>
              <span className="label">{k}</span>
              <span className="value" style={kind === 'profit' ? { fontSize: 18, fontWeight: 700, color: s.profit < 0 ? 'var(--red)' : 'var(--green)' }
                : kind === 'missing' ? { color: 'var(--red)' } : undefined}>{val}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="actions" style={{ paddingTop: 0 }}>
        <button type="button" className="btn" onClick={onSign}>{t('Sign off page {n}', { n: book.day.pageNo })}</button>
      </div>
    </main>
  );
}
