import { useEffect, useState } from 'react';
import {
  formatNaira,
  isBalanced,
  suggestCauses,
  variance,
  type AdjustmentReason,
  type Entry,
  type Kobo,
  type Suggestion,
} from '@ledjah/ledger';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLocation } from 'wouter';
import { accountForGap, addEntry, closeDay, removeEntry, settlePending } from '../book';
import { entryLabel, PROVIDER_LABEL, TYPE_LABEL } from '../copy';
import { deleteKV, getKV, setKV, type ClosingDraft, type StoredDay } from '../db';
import { useBook, useBusiness, useRateCards, type Book } from '../hooks';
import { AmountDisplay, buzz, Choice, Icon, NumberPad, Progress, TopBar, useAmount } from '../ui';

export function CloseDay({ day }: { day: StoredDay }) {
  const draft = useLiveQuery(async () => (await getKV('closing')) ?? null, []);
  const book = useBook(day.id);
  const business = useBusiness();
  const [, navigate] = useLocation();

  // A draft from an older page is stale.
  useEffect(() => {
    if (draft && draft.dayId !== day.id) void deleteKV('closing');
  }, [draft, day.id]);

  if (draft === undefined || !book) return <main className="screen" />;
  const d: ClosingDraft = draft && draft.dayId === day.id ? draft : { dayId: day.id, cash: null, float: null };
  const save = (next: Partial<ClosingDraft>) => setKV('closing', { ...d, ...next });

  if (d.cash === null) {
    return (
      <CountStep key="cash" step={1} title="How much cash do you have?" sub="Count all the cash at your stand and type the total."
        onBack={() => { void deleteKV('closing'); navigate('/'); }}
        onDone={(k) => save({ cash: k })} />
    );
  }
  if (d.float === null) {
    const provider = business?.provider === 'other' ? business.providerOther || 'POS' : PROVIDER_LABEL[business?.provider ?? 'moniepoint'];
    return (
      <CountStep key="float" step={2} title="What's your POS balance?" sub={`Check the balance on your ${provider} app and type it.`}
        onBack={() => save({ cash: null })}
        onDone={(k) => save({ float: k })} />
    );
  }

  const v = variance(book.summary, d.cash, d.float);
  if (isBalanced(v)) {
    return (
      <Balanced book={book} onSign={async () => {
        await closeDay(day.id, { cash: d.cash!, float: d.float! });
        await deleteKV('closing');
        buzz();
        navigate('/');
      }} />
    );
  }
  return <AccountForIt book={book} actual={{ cash: d.cash, float: d.float }} onBack={() => save({ float: null })} />;
}

function CountStep(props: { step: number; title: string; sub: string; onBack: () => void; onDone: (k: Kobo) => void }) {
  const amount = useAmount();
  return (
    <main className="screen">
      <TopBar onBack={props.onBack} />
      <Progress step={props.step} of={2} />
      <div className="intro"><h1 className="title">{props.title}</h1><p className="sub">{props.sub}</p></div>
      <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><AmountDisplay kobo={amount.kobo} /></div>
      <NumberPad onPress={amount.press} />
      <div className="actions"><button type="button" className="btn" onClick={() => props.onDone(amount.kobo)}>Continue</button></div>
    </main>
  );
}

type Option =
  | { id: 'unlogged'; s: Extract<Suggestion, { kind: 'unlogged' }> }
  | { id: 'duplicate'; s: Extract<Suggestion, { kind: 'duplicate' }> }
  | { id: 'forgot' }
  | { id: 'pending' }
  | { id: 'reason'; reason: AdjustmentReason; title: string; desc: string };

function AccountForIt({ book, actual, onBack }: { book: Book; actual: { cash: Kobo; float: Kobo }; onBack: () => void }) {
  const cards = useRateCards();
  const [, navigate] = useLocation();
  const v = variance(book.summary, actual.cash, actual.float);
  const side: 'cash' | 'float' = v.cash !== 0 ? 'cash' : 'float';
  const gap = v[side];
  const short = gap < 0;
  const dayEntries = book.entries.filter((e) => e.dayId === book.day.id);
  const suggestions = cards ? suggestCauses({ variance: v, cards, openPending: book.pending, dayEntries }) : [];
  const pendingHint = suggestions.find((s): s is Extract<Suggestion, { kind: 'pending' }> => s.kind === 'pending');

  const options: Option[] = [];
  const unlogged = suggestions.find((s): s is Extract<Suggestion, { kind: 'unlogged' }> => s.kind === 'unlogged');
  options.push(unlogged ? { id: 'unlogged', s: unlogged } : { id: 'forgot' });
  const dup = suggestions.find((s): s is Extract<Suggestion, { kind: 'duplicate' }> => s.kind === 'duplicate');
  if (dup) options.push({ id: 'duplicate', s: dup });
  const pendingFits = book.pending.length > 0 && ((side === 'cash' && short) || (side === 'float' && !short));
  if (pendingFits) options.push({ id: 'pending' });
  if (short && side === 'float') options.push({ id: 'reason', reason: 'pos_fees', title: 'POS fees', desc: 'Saved as fees for today' });
  if (short && side === 'cash') {
    options.push({ id: 'reason', reason: 'personal', title: 'I took it out for myself', desc: 'Not counted against your profit' });
    options.push({ id: 'reason', reason: 'expense', title: 'I spent it on the business', desc: 'Saved as an expense' });
  }
  options.push(short
    ? { id: 'reason', reason: 'unknown', title: "I don't know", desc: 'Saved as missing money' }
    : { id: 'reason', reason: 'extra', title: "I don't know", desc: 'Saved as extra money' });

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
    setPendingId(pendingHint?.entryId ?? book.pending[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.cash, v.float, cardsReady, book.pending.length]);

  const chosen = options.find((o) => key(o) === picked);

  async function apply() {
    if (!chosen) return;
    const dayId = book.day.id;
    switch (chosen.id) {
      case 'unlogged': {
        const { type, amount, charge, chargeMethod } = chosen.s;
        await addEntry({ dayId, type, amount, charge, fee: 0, chargeMethod, chargeCustom: false, status: 'done' });
        break;
      }
      case 'duplicate':
        await removeEntry(chosen.s.entryId);
        break;
      case 'forgot':
        navigate('/new?then=close');
        return;
      case 'pending': {
        const p = book.pending.find((e) => e.id === pendingId);
        if (!p) return;
        const credited = (pendingHint?.entryId === p.id && pendingHint.explains === 'credited') || side === 'float';
        if (credited) await settlePending(p.id, dayId);
        else await accountForGap({ dayId, side: 'cash', gap: Math.max(gap, -p.amount), reason: 'pending_cash', linkId: p.id });
        break;
      }
      case 'reason':
        await accountForGap({ dayId, side, gap, reason: chosen.reason });
        break;
    }
    buzz();
  }

  return (
    <main className="screen">
      <TopBar onBack={onBack} />
      <div className="pad" style={{ paddingTop: 12 }}>
        <div className="card card-pad">
          <GapLine label="Cash" expected={book.summary.expectedCash} actual={actual.cash} gap={v.cash} />
          <GapLine label="POS balance" expected={book.summary.expectedFloat} actual={actual.float} gap={v.float} />
        </div>
      </div>
      <div className="intro">
        <h1 className="title">{short ? `What happened to the ${formatNaira(-gap)}?` : `Where did the extra ${formatNaira(gap)} come from?`}</h1>
        <p className="sub">{side === 'cash' ? 'Your cash' : 'Your POS balance'} is {short ? 'short' : 'over'}. Pick the reason so your book stays right.</p>
      </div>
      <div role="radiogroup" aria-label="Reason" className="pad stack" style={{ paddingTop: 16 }}>
        {options.map((o) => (
          <Choice key={key(o)} checked={picked === key(o)} onSelect={() => setPicked(key(o))} likely={likely(o)} {...describe(o, book)} />
        ))}
        {chosen?.id === 'pending' && book.pending.length > 0 && (
          <div role="radiogroup" aria-label="Which pending transaction" className="stack" style={{ paddingLeft: 12 }}>
            {book.pending.map((p) => (
              <Choice key={p.id} checked={pendingId === p.id} onSelect={() => setPendingId(p.id)}
                title={`${formatNaira(p.amount)} · ${entryLabel(p)}`} desc={p.customerPhone ?? undefined} />
            ))}
          </div>
        )}
      </div>
      <div className="actions"><button type="button" className="btn" disabled={!chosen} onClick={apply}>Continue</button></div>
    </main>
  );
}

function describe(o: Option, book: Book): { title: string; desc: string } {
  switch (o.id) {
    case 'unlogged':
      return { title: 'I forgot to write an entry', desc: `Add the ${formatNaira(o.s.amount)} "${TYPE_LABEL[o.s.type]}"` };
    case 'duplicate': {
      const e = book.entries.find((x) => x.id === o.s.entryId) as Entry | undefined;
      return { title: 'I wrote an entry twice', desc: `Remove the extra ${formatNaira(o.s.amount)}${e ? ` "${entryLabel(e)}"` : ''}` };
    }
    case 'forgot':
      return { title: 'I forgot to write an entry', desc: "We'll open a new entry" };
    case 'pending':
      return { title: 'A transaction is pending', desc: 'Pick it from your pending list' };
    case 'reason':
      return { title: o.title, desc: o.desc };
  }
}

function GapLine({ label, expected, actual, gap }: { label: string; expected: Kobo; actual: Kobo; gap: Kobo }) {
  return (
    <div className="line">
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="label">{label}</span>
        <span className="small" style={{ fontSize: 13 }}>Should be {formatNaira(expected)} · you have {formatNaira(actual)}</span>
      </span>
      {gap === 0 ? (
        <span className="badge badge-over">Right</span>
      ) : (
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="value">{formatNaira(Math.abs(gap))}</span>
          <span className={`badge ${gap < 0 ? 'badge-short' : 'badge-over'}`}>{gap < 0 ? 'Short' : 'Over'}</span>
        </span>
      )}
    </div>
  );
}

function Balanced({ book, onSign }: { book: Book; onSign: () => void }) {
  const s = book.summary;
  const rows: Array<[string, string, string?]> = [
    ['Charges', formatNaira(s.charges)],
    ...(s.fees ? [['POS fees', formatNaira(-s.fees)] as [string, string]] : []),
    ...(s.expenses ? [['Expenses', formatNaira(-s.expenses)] as [string, string]] : []),
    ['Profit today', formatNaira(s.profit), 'profit'],
    ...(s.missing ? [['Missing money', formatNaira(-s.missing), 'missing'] as [string, string, string]] : []),
    ['Entries', String(s.count)],
    ...(book.pending.length ? [['Still pending', String(book.pending.length)] as [string, string]] : []),
  ];
  return (
    <main className="screen">
      <div className="pad grow" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 22 }}>
        <span className="mark"><Icon name="check" size={32} stroke={2.4} /></span>
        <div className="stack">
          <h1 className="title-xl">Page {book.day.pageNo} is balanced</h1>
          <p className="sub">Everything is accounted for. Tomorrow starts with what you have now.</p>
        </div>
        <div className="card card-pad">
          {rows.map(([k, val, kind]) => (
            <div className="line" key={k}>
              <span className="label">{k}</span>
              <span className="value" style={kind === 'profit' ? { fontSize: 20, fontWeight: 700, color: s.profit < 0 ? 'var(--red)' : 'var(--green)' }
                : kind === 'missing' ? { color: 'var(--red)' } : undefined}>{val}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="actions"><button type="button" className="btn" onClick={onSign}>Sign off page {book.day.pageNo}</button></div>
    </main>
  );
}
