import { useState } from 'react';
import {
  chargeForEntry,
  formatNaira,
  naira,
  QUICK_CHARGES,
  type ChargeMethod,
  type EntryType,
  type Kobo,
} from '@ledjah/ledger';
import { Link, useLocation, useSearch } from 'wouter';
import { addEntry, removeEntry } from '../book';
import { TYPE_LABEL } from '../copy';
import { useRateCards } from '../hooks';
import type { StoredDay } from '../db';
import { AmountDisplay, buzz, Icon, NumberPad, Segmented, Sheet, TopBar, TYPE_ICON, useAmount, useToast } from '../ui';

/** What the agent picks; "move" becomes move_to_float or move_to_cash on the next screen. */
export type Kind = 'withdrawal' | 'transfer' | 'deposit' | 'bill' | 'move' | 'expense';
const KINDS: Array<[Kind, string]> = [
  ['withdrawal', TYPE_LABEL.withdrawal],
  ['transfer', TYPE_LABEL.transfer],
  ['deposit', TYPE_LABEL.deposit],
  ['bill', TYPE_LABEL.bill],
  ['move', 'Move money'],
  ['expense', TYPE_LABEL.expense],
];

/** Where to go after saving: back to Today, or back into closing when adding a forgotten entry. */
function useReturnTo(): string {
  const params = new URLSearchParams(useSearch());
  return params.get('then') === 'close' ? '/close' : '/';
}

export function EntryTypePicker() {
  const search = useSearch();
  const back = useReturnTo();
  return (
    <main className="screen">
      <TopBar close={back} />
      <div className="intro"><h1 className="title">What happened?</h1></div>
      <nav aria-label="Entry type" className="pad" style={{ paddingTop: 18 }}>
        <div className="card" style={{ padding: '0 14px' }}>
          {KINDS.map(([k, label]) => (
            <Link key={k} href={`/new/${k}${search ? `?${search}` : ''}`} className="list-item">
              <span className="tile tile-green"><Icon name={k === 'move' ? 'move' : TYPE_ICON[k]} size={19} /></span>
              <span className="main"><span className="name" style={{ fontSize: 16 }}>{label}</span></span>
              <span className="c-faint" style={{ display: 'flex' }}><Icon name="chevron" size={16} stroke={2} /></span>
            </Link>
          ))}
        </div>
      </nav>
    </main>
  );
}

const QUICK_AMOUNTS = [5_000, 10_000, 20_000].map(naira);

export function EntryAmount({ kind, day }: { kind: Kind; day: StoredDay }) {
  const cards = useRateCards();
  const amount = useAmount();
  const [direction, setDirection] = useState<'move_to_float' | 'move_to_cash'>('move_to_float');
  const [custom, setCustom] = useState<{ charge: Kobo } | null>(null);
  const [method, setMethod] = useState<ChargeMethod | null>(null);
  const [pending, setPending] = useState(false);
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [sheet, setSheet] = useState(false);
  const [, navigate] = useLocation();
  const toast = useToast();
  const search = useSearch();
  const returnTo = useReturnTo();

  const type: EntryType = kind === 'move' ? direction : kind;
  const takesCharge = type === 'withdrawal' || type === 'transfer' || type === 'deposit' || type === 'bill';
  const canPend = type === 'withdrawal' || type === 'transfer' || type === 'deposit';
  const tableCharge = cards && takesCharge ? chargeForEntry(cards, type, amount.kobo) : 0;
  const charge = custom ? custom.charge : tableCharge;
  const withdrawalCard = cards?.find((c) => c.kind === 'withdrawal');
  const chargeMethod: ChargeMethod = type === 'withdrawal' ? method ?? withdrawalCard?.defaultChargeMethod ?? 'cash' : 'cash';
  const needsCharge = takesCharge && amount.kobo > 0 && charge === null;
  const canSave = amount.kobo > 0 && !needsCharge && (kind !== 'expense' || note.trim().length > 0);

  async function save() {
    if (!canSave) return;
    const id = await addEntry({
      dayId: day.id,
      type,
      amount: amount.kobo,
      charge: takesCharge ? charge ?? 0 : 0,
      fee: 0,
      chargeMethod: takesCharge ? chargeMethod : null,
      chargeCustom: !!custom,
      status: pending && canPend ? 'pending' : 'done',
      customerPhone: pending && phone.trim() ? phone.trim() : null,
      note: note.trim() || null,
    });
    buzz();
    toast({ text: pending && canPend ? 'Saved as pending' : 'Saved', undo: () => void removeEntry(id) });
    navigate(returnTo);
  }

  const title = kind === 'move' ? 'Move money' : TYPE_LABEL[type];
  return (
    <main className="screen">
      <TopBar back={`/new${search ? `?${search}` : ''}`} label={title} />

      {kind === 'move' && (
        <div className="pad" style={{ paddingTop: 12 }}>
          <Segmented label="Direction" value={direction} onChange={setDirection}
            options={[['move_to_float', 'Cash → POS'], ['move_to_cash', 'POS → cash']]} />
        </div>
      )}

      <div className="pad" style={{ paddingTop: 18, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        <AmountDisplay kobo={amount.kobo} />
        {takesCharge && amount.kobo > 0 && (
          <button type="button" className="chip" onClick={() => setSheet(true)}>
            {charge === null ? <span className="accent">Type the charge</span> : (
              <>Charge <strong>{formatNaira(charge)}</strong>{type === 'withdrawal' && <> · {chargeMethod === 'swipe' ? 'on swipe' : 'cash'}</>}
                <span className="accent">Change</span></>
            )}
          </button>
        )}
        {amount.kobo === 0 && kind !== 'expense' && (
          <div className="chips">
            {QUICK_AMOUNTS.map((q) => (
              <button key={q} type="button" className="chip" onClick={() => amount.set(q)}>{formatNaira(q)}</button>
            ))}
          </div>
        )}
      </div>

      {kind === 'expense' && (
        <div className="pad" style={{ paddingTop: 16 }}>
          <input className="input" aria-label="What was it for?" placeholder="What was it for? e.g. Food" value={note}
            maxLength={60} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}

      {canPend && (
        <div className="pad" style={{ paddingTop: 16 }}>
          <div className="pending-box" style={pending ? undefined : { background: 'var(--card)', borderColor: 'var(--border)' }}>
            <button type="button" role="switch" aria-checked={pending} className="switch" onClick={() => setPending(!pending)}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 15, fontWeight: 600 }}>Money hasn't come in</span>
                <span style={{ fontSize: 13 }} className={pending ? 'c-amber' : 'c-faint'}>
                  {pending ? "Save as pending. Don't give cash yet." : 'Turn on if the transaction is stuck.'}
                </span>
              </span>
              <span className="track" aria-hidden="true" />
            </button>
            {pending && (
              <input className="input" aria-label="Customer's phone (optional)" placeholder="Customer's phone (optional)"
                inputMode="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)}
                style={{ borderColor: 'var(--amber-line)' }} />
            )}
          </div>
        </div>
      )}

      <div className="grow" style={{ minHeight: 16 }} />
      <NumberPad onPress={amount.press} />
      <div className="actions">
        {needsCharge ? (
          <button type="button" className="btn" onClick={() => setSheet(true)}>Set the charge</button>
        ) : (
          <button type="button" className={'btn' + (pending && canPend ? ' btn-amber' : '')} disabled={!canSave} onClick={save}>
            {pending && canPend ? <><Icon name="clock" stroke={2.2} />Save as pending</> : 'Save'}
          </button>
        )}
      </div>

      {sheet && (
        <ChargeSheet
          amount={amount.kobo}
          usual={tableCharge}
          value={charge}
          method={type === 'withdrawal' ? chargeMethod : null}
          onClose={() => setSheet(false)}
          onDone={(c, m) => {
            setCustom(c === tableCharge ? null : { charge: c });
            if (m) setMethod(m);
            setSheet(false);
          }}
        />
      )}
    </main>
  );
}

function ChargeSheet(props: {
  amount: Kobo;
  usual: Kobo | null;
  value: Kobo | null;
  method: ChargeMethod | null;
  onClose: () => void;
  onDone: (charge: Kobo, method: ChargeMethod | null) => void;
}) {
  const [charge, setCharge] = useState<Kobo | null>(props.value);
  const [method, setMethod] = useState<ChargeMethod | null>(props.method);
  const [other, setOther] = useState(props.value !== null && !QUICK_CHARGES.includes(props.value) && props.value !== props.usual);
  const picks = [...new Set([...QUICK_CHARGES, ...(props.usual !== null ? [props.usual] : [])])].sort((a, b) => a - b);

  return (
    <Sheet label="Charge for this entry" onClose={props.onClose}>
      <div className="stack" style={{ gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' }}>Charge for this {formatNaira(props.amount)}</h2>
        <span className="small">{props.usual !== null ? `Your usual charge is ${formatNaira(props.usual)}.` : 'No usual charge above ₦100,000. Type it.'}</span>
      </div>
      <div className="grid3" role="group" aria-label="Charge">
        {picks.map((p) => (
          <button key={p} type="button" className="pick" aria-pressed={!other && charge === p} onClick={() => { setOther(false); setCharge(p); }}>
            {formatNaira(p)}{p === props.usual && <small>Usual</small>}
          </button>
        ))}
        <button type="button" className="pick" aria-pressed={other} onClick={() => setOther(true)}>Other</button>
      </div>
      {other && (
        <input className="input" autoFocus inputMode="numeric" aria-label="Charge in naira" placeholder="Type the charge in ₦"
          value={charge !== null ? String(charge / 100) : ''}
          onChange={(e) => { const v = e.target.value.replace(/[^0-9]/g, ''); setCharge(v ? naira(Number(v)) : null); }} />
      )}
      {method && (
        <div className="stack">
          <span style={{ fontSize: 14, fontWeight: 500 }}>How was the charge paid?</span>
          <Segmented label="How the charge was paid" value={method} onChange={setMethod}
            options={[['cash', 'In cash'], ['swipe', 'Added to swipe']]} />
        </div>
      )}
      <span className="small">Only this entry changes. Your charge table stays the same.</span>
      <button type="button" className="btn" disabled={charge === null} onClick={() => charge !== null && props.onDone(charge, method)}>Done</button>
    </Sheet>
  );
}
