import { useEffect, useState } from 'react';
import {
  chargeForEntry,
  effectOf,
  expectedFloats,
  formatNaira,
  naira,
  QUICK_CHARGES,
  type ChargeMethod,
  type EntryType,
  type Kobo,
} from '@ledjah/ledger';
import { Link, Redirect, useLocation, useSearch } from 'wouter';
import { addEntry, removeEntry } from '../book';
import { typeLabel } from '../copy';
import { t } from '../i18n';
import { useBook, useBusiness, useRateCards } from '../hooks';
import { useLiveQuery } from 'dexie-react-hooks';
import { getKV, setKV } from '../db';
import { namedDayPos } from '../pos';
import type { StoredDay } from '../db';
import { AmountDisplay, buzz, Drawer, Icon, NumberPad, Segmented, Sheet, TopBar, TYPE_ICON, useAmount, useToast } from '../ui';

/** What the agent picks; "move" becomes move_to_float or move_to_cash on the next screen. */
// No "deposit": a customer adding money to send on is "Customer sent money", however they paid.
export type Kind = 'withdrawal' | 'transfer' | 'bill' | 'move' | 'expense';
const KINDS: Kind[] = ['withdrawal', 'transfer', 'bill', 'move', 'expense'];

/** How a customer who sent money paid you: the money itself, and the charge. */
type Pay = { paidWith: ChargeMethod; chargeMethod: ChargeMethod };
const kindLabel = (k: Kind) => (k === 'move' ? t('Move money') : typeLabel(k));

/** Where to go after saving: back to Today, or back into closing when adding a forgotten entry. */
function useReturnTo(): string {
  const params = new URLSearchParams(useSearch());
  return params.get('then') === 'close' ? '/close' : '/';
}

export function EntryTypePicker({ stale }: { stale?: boolean }) {
  const search = useSearch();
  const back = useReturnTo();
  // An earlier day's page is still open: close it first (adding a forgotten entry from closing is fine).
  if (stale && back !== '/close') return <Redirect to="/close" />;
  return (
    <main className="screen">
      <TopBar close={back} />
      <div className="intro" style={{ paddingTop: 18 }}><h1 className="title">{t('What happened?')}</h1></div>
      <nav aria-label={t('Entry type')} className="pad" style={{ paddingTop: 18 }}>
        <div className="card" style={{ padding: '0 14px' }}>
          {KINDS.map((k) => (
            <Link key={k} href={`/new/${k}${search ? `?${search}` : ''}`} className="list-item big">
              <span className="tile lg tile-green"><Icon name={k === 'move' ? 'move' : TYPE_ICON[k]} size={19} /></span>
              <span className="main"><span className="name">{kindLabel(k)}</span></span>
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
  const business = useBusiness();
  const lastPos = useLiveQuery(async () => (await getKV('lastPos')) ?? null, []);
  const [picked, setPicked] = useState<string | null>(null);

  const type: EntryType = kind === 'move' ? direction : kind;
  // Which POS the money moved on. Expenses are cash only.
  const posList = namedDayPos(day, business);
  const usesPos = type !== 'expense';
  const params = new URLSearchParams(search);
  const fromUrl = params.get('pos');
  const posId = fromUrl && posList.some((p) => p.id === fromUrl) ? fromUrl : picked ?? posList[0]?.id ?? null;
  const needsPick = usesPos && posList.length > 1 && !(fromUrl && posList.some((p) => p.id === fromUrl));
  const withPos = (id: string | null) => { const q = new URLSearchParams(search); if (id) q.set('pos', id); else q.delete('pos'); const str = q.toString(); return `/new/${kind}${str ? `?${str}` : ''}`; };
  const takesCharge = type === 'withdrawal' || type === 'transfer' || type === 'bill';
  const canPend = type === 'withdrawal' || type === 'transfer';
  const tableCharge = cards && takesCharge ? chargeForEntry(cards, type, amount.kobo) : 0;
  const charge = custom ? custom.charge : tableCharge;
  // A withdrawal's charge can be paid in cash or added to the card swipe/transfer; it changes where the money is.
  const asksMethod = type === 'withdrawal' && (charge ?? 0) > 0;
  const [askMethod, setAskMethod] = useState(false);
  // Sent money: the customer may hand you cash, or transfer/swipe into your POS, for the money and for the charge.
  const [askPay, setAskPay] = useState(false);
  const needsCharge = takesCharge && amount.kobo > 0 && charge === null;

  // A POS can't go below ₦0: you can't send out more than is on it. Pending entries move nothing yet.
  const book = useBook(day.id);
  const posBalance = usesPos && posId && book ? expectedFloats(day, book.entries)[posId] ?? 0 : null;
  const posLabel = posList.find((p) => p.id === posId)?.label ?? 'POS';
  const overdraws = (chargeMethod: ChargeMethod | null, paidWith: ChargeMethod | null) => {
    if (posBalance === null || (pending && canPend) || amount.kobo === 0) return false;
    const { float } = effectOf({
      id: '', dayId: day.id, createdAt: '', type, amount: amount.kobo, charge: takesCharge ? charge ?? 0 : 0, fee: 0,
      chargeMethod, paidWith, chargeCustom: false, status: 'done',
    });
    return posBalance + float < 0;
  };
  // Transfers depend on how the customer paid, so they are checked per choice in the drawer.
  const tooMuch = type !== 'transfer' && overdraws(type === 'withdrawal' ? method ?? 'cash' : 'cash', null);
  const canSave = amount.kobo > 0 && !needsCharge && !tooMuch && (kind !== 'expense' || note.trim().length > 0);

  async function save(chosen?: ChargeMethod, pay?: Pay) {
    if (!canSave) return;
    const m = chosen ?? method;
    // Ask how the charge was paid right before saving, instead of guessing.
    if (asksMethod && !m) { setAskMethod(true); return; }
    if (type === 'transfer' && !pay) { setAskPay(true); return; }
    if (type === 'transfer' && overdraws(pay!.chargeMethod, pay!.paidWith)) return;
    setAskMethod(false); setAskPay(false);
    const chargeMethod: ChargeMethod = type === 'withdrawal' ? m ?? 'cash' : type === 'transfer' ? pay!.chargeMethod : 'cash';
    const id = await addEntry({
      dayId: day.id,
      type,
      amount: amount.kobo,
      charge: takesCharge ? charge ?? 0 : 0,
      fee: 0,
      chargeMethod: takesCharge ? chargeMethod : null,
      paidWith: type === 'transfer' ? pay!.paidWith : null,
      chargeCustom: !!custom,
      status: pending && canPend ? 'pending' : 'done',
      customerPhone: pending && phone.trim() ? phone.trim() : null,
      note: note.trim() || null,
      posId: usesPos ? posId : null,
    });
    if (usesPos && posId && posList.length > 1) void setKV('lastPos', posId);
    buzz();
    toast({ text: pending && canPend ? t('Saved as pending') : t('Saved'), undo: () => void removeEntry(id) });
    navigate(returnTo);
  }

  const title = kind === 'move' ? t('Move money') : typeLabel(type);
  const backTo = `/new${(() => { const q = new URLSearchParams(search); q.delete('pos'); const str = q.toString(); return str ? `?${str}` : ''; })()}`;

  if (needsPick) {
    return (
      <PosPicker title={title} back={backTo} day={day} list={posList} lastPos={lastPos}
        onPick={(id) => { setPicked(id); navigate(withPos(id), { replace: true }); }} />
    );
  }

  return (
    <main className="screen">
      <TopBar back={backTo} label={title} />


      {kind === 'move' && (
        <div className="pad" style={{ paddingTop: 12 }}>
          <Segmented label={t('Direction')} value={direction} onChange={setDirection}
            options={[['move_to_float', t('Cash → POS')], ['move_to_cash', t('POS → cash')]]} />
        </div>
      )}

      <div className="pad" style={{ paddingTop: 18, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
        {usesPos && posList.length > 1 && (
          <Link href={withPos(null)} replace className="pos-on">
            <b>{t('On {pos}', { pos: posList.find((p) => p.id === posId)?.label ?? '' })}</b><span className="accent">{t('Change')}</span>
          </Link>
        )}
        <AmountDisplay kobo={amount.kobo} small />
        {takesCharge && amount.kobo > 0 && (
          <button type="button" className="chip" onClick={() => setSheet(true)}>
            {charge === null ? <span className="accent">{t('Type the charge')}</span> : (
              <>{t('Charge')} <strong>{formatNaira(charge)}</strong>{type === 'withdrawal' && method && <> · {method === 'swipe' ? t('transfer/card') : t('cash')}</>}
                <span className="accent">{t('Change')}</span></>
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
          <input className="input" aria-label={t('What was it for?')} placeholder={t('What was it for? e.g. Food')} value={note} style={{ fontSize: 15 }}
            maxLength={60} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}

      {canPend && (
        <div className="pad" style={{ paddingTop: 16 }}>
          <div className={'pending-box' + (pending ? '' : ' off')}>
            <button type="button" role="switch" aria-checked={pending} className="switch" onClick={() => setPending(!pending)}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>{t("Money hasn't come in")}</span>
                <span style={{ fontSize: 12 }} className={pending ? 'c-amber' : 'c-muted'}>
                  {pending ? t("Save as pending. Don't give cash yet.") : t('Turn on if the transaction is stuck.')}
                </span>
              </span>
              <span className="track" aria-hidden="true" />
            </button>
            {pending && (
              <input className="pending-input" aria-label={t("Customer's phone (optional)")} placeholder={t("Customer's phone (optional)")}
                inputMode="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} />
            )}
          </div>
        </div>
      )}

      {tooMuch && posBalance !== null && (
        <p className="error" role="alert">{t("{pos} only has {amount}. Your POS can't go below ₦0.", { pos: posLabel, amount: formatNaira(posBalance) })}
          {' '}<Link href={`/balances/${encodeURIComponent(posId ?? '')}`} className="accent">{t('Update {pos} balance', { pos: posLabel })}</Link></p>
      )}
      <div className="grow" style={{ minHeight: 16 }} />
      <NumberPad onPress={amount.press} />
      <div className="actions" style={{ paddingTop: 14 }}>
        {needsCharge ? (
          <button type="button" className="btn" onClick={() => setSheet(true)}>{t('Set the charge')}</button>
        ) : (
          <button type="button" className={'btn' + (pending && canPend ? ' btn-amber' : '')} disabled={!canSave} onClick={() => void save()}>
            {pending && canPend ? <><Icon name="clock" stroke={2.2} />{t('Save as pending')}</> : t('Save')}
          </button>
        )}
      </div>

      {sheet && (
        <ChargeSheet
          amount={amount.kobo}
          title={title}
          usual={tableCharge}
          value={charge}
          method={type === 'withdrawal' ? method : null}
          onClose={() => setSheet(false)}
          onDone={(c, m) => {
            setCustom(c === tableCharge ? null : { charge: c });
            if (m) setMethod(m);
            setSheet(false);
          }}
        />
      )}

      <Drawer open={askMethod} onClose={() => setAskMethod(false)} title={t('How was the {amount} charge paid?', { amount: formatNaira(charge ?? 0) })}>
        <div className="method-pick">
          <button type="button" className="method-btn" onClick={() => { setMethod('cash'); void save('cash'); }}>
            <span className="tile lg tile-green"><Icon name="cash" size={20} /></span>
            <span className="txt"><b>{t('With cash')}</b><small>{t('The customer gave you the charge in cash.')}</small></span>
          </button>
          <button type="button" className="method-btn" onClick={() => { setMethod('swipe'); void save('swipe'); }}>
            <span className="tile lg tile-green"><Icon name="card" size={20} /></span>
            <span className="txt"><b>{t('With transfer/card')}</b><small>{t('The charge was added to the POS amount.')}</small></span>
          </button>
        </div>
      </Drawer>

      <Drawer open={askPay} onClose={() => setAskPay(false)}
        title={charge ? t('How did the customer pay {amount} + {charge}?', { amount: formatNaira(amount.kobo), charge: formatNaira(charge) })
          : t('How did the customer give you {amount}?', { amount: formatNaira(amount.kobo) })}>
        <div className="method-pick">
          {(charge ? PAY_CHOICES : PAY_CHOICES_NO_CHARGE).map((c) => {
            const blocked = overdraws(c.pay.chargeMethod, c.pay.paidWith);
            return (
              <button key={c.label} type="button" className="method-btn" disabled={blocked} onClick={() => void save(undefined, c.pay)}>
                <span className="tile lg tile-green"><Icon name={c.pay.paidWith === 'cash' ? 'cash' : 'card'} size={20} /></span>
                <span className="txt"><b>{t(c.label)}</b>
                  <small className={blocked ? 'c-red' : undefined}>{blocked && posBalance !== null
                    ? t('Not enough on {pos}: it has {amount}.', { pos: posLabel, amount: formatNaira(posBalance) }) : t(c.hint)}</small></span>
              </button>
            );
          })}
        </div>
        {(charge ? PAY_CHOICES : PAY_CHOICES_NO_CHARGE).some((c) => overdraws(c.pay.chargeMethod, c.pay.paidWith)) && (
          <Link href={`/balances/${encodeURIComponent(posId ?? '')}`} className="btn btn-secondary">{t('Funded {pos}? Update its balance', { pos: posLabel })}</Link>
        )}
      </Drawer>
    </main>
  );
}

const PAY_CHOICES: Array<{ label: string; hint: string; pay: Pay }> = [
  { label: 'All in cash', hint: 'The customer gave you the money and the charge in cash.', pay: { paidWith: 'cash', chargeMethod: 'cash' } },
  { label: 'All by transfer or card', hint: 'The money and the charge came into your POS.', pay: { paidWith: 'swipe', chargeMethod: 'swipe' } },
  { label: 'Money in cash, charge by transfer', hint: 'Cash for the money. The charge came into your POS.', pay: { paidWith: 'cash', chargeMethod: 'swipe' } },
  { label: 'Money by transfer or card, charge in cash', hint: 'The money came into your POS. The charge was paid in cash.', pay: { paidWith: 'swipe', chargeMethod: 'cash' } },
];
const PAY_CHOICES_NO_CHARGE: Array<{ label: string; hint: string; pay: Pay }> = [
  { label: 'Cash', hint: 'The customer gave you cash.', pay: { paidWith: 'cash', chargeMethod: 'cash' } },
  { label: 'Transfer or card', hint: 'The money came into your POS.', pay: { paidWith: 'swipe', chargeMethod: 'cash' } },
];

function ChargeSheet(props: {
  amount: Kobo;
  title: string;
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
    <Sheet label={t('Charge for this entry')} onClose={props.onClose}
      peek={<><span>{props.title}</span><span>{formatNaira(props.amount)}</span></>}>
      <div className="stack" style={{ gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' }}>{t('Charge for this {amount}', { amount: formatNaira(props.amount) })}</h2>
        <span className="small" style={{ fontSize: 14 }}>{props.usual !== null ? t('Your usual charge is {amount}.', { amount: formatNaira(props.usual) }) : t('No usual charge above ₦100,000. Type it.')}</span>
      </div>
      <div className="grid3" role="group" aria-label={t('Charge')}>
        {picks.map((p) => (
          <button key={p} type="button" className="pick" aria-pressed={!other && charge === p} onClick={() => { setOther(false); setCharge(p); }}>
            {formatNaira(p)}{p === props.usual && <small>{t('Usual')}</small>}
          </button>
        ))}
        <button type="button" className="pick" aria-pressed={other} onClick={() => setOther(true)}>{t('Other')}</button>
      </div>
      {other && (
        <input className="charge-input" autoFocus inputMode="numeric" aria-label={t('Charge in naira')} placeholder={t('Type the charge in ₦')}
          value={charge !== null ? String(charge / 100) : ''}
          onChange={(e) => { const v = e.target.value.replace(/[^0-9]/g, ''); setCharge(v ? naira(Number(v)) : null); }} />
      )}
      {method && (
        <div className="stack">
          <span style={{ fontSize: 13, fontWeight: 500 }}>{t('How was the charge paid?')}</span>
          <Segmented tall label={t('How was the charge paid?')} value={method} onChange={setMethod}
            options={[['cash', t('With cash')], ['swipe', t('With transfer/card')]]} />
        </div>
      )}
      <span className="small" style={{ lineHeight: 1.5 }}>
        {props.usual !== null ? t('Only this entry changes. Your usual charge stays {amount}.', { amount: formatNaira(props.usual) }) : t('Only this entry changes.')}
      </span>
      <div style={{ marginTop: 'auto' }}>
        <button type="button" className="btn" disabled={charge === null} onClick={() => charge !== null && props.onDone(charge, method)}>{t('Done')}</button>
      </div>
    </Sheet>
  );
}

/** Full-screen "Which POS?": the cards come in one by one; the chosen one grows and ticks, then we move on. */
function PosPicker(props: {
  title: string; back: string; day: StoredDay; list: ReturnType<typeof namedDayPos>; lastPos: string | null | undefined;
  onPick: (id: string) => void;
}) {
  const book = useBook(props.day.id);
  const floats = book ? expectedFloats(props.day, book.entries) : {};
  const [chosen, setChosen] = useState<string | null>(null);
  const choose = (id: string) => {
    if (chosen) return;
    setChosen(id);
    buzz();
    window.setTimeout(() => props.onPick(id), 320);
  };
  // On a computer, 1, 2, 3… pick a POS.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const i = Number(e.key) - 1;
      if (Number.isInteger(i) && i >= 0 && i < props.list.length) choose(props.list[i]!.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <main className="screen">
      <TopBar back={props.back} label={props.title} />
      <div className="picker">
        <div className="picker-head">
          <h1 className="title">{t('Which POS?')}</h1>
          <p className="sub">{t('Pick the POS this money moved on.')}</p>
        </div>
        <div className="picker-list" role="radiogroup" aria-label={t('Which POS?')}>
          {props.list.map((p, i) => (
            <button key={p.id} type="button" role="radio" aria-checked={chosen === p.id}
              className={'picker-card' + (chosen === p.id ? ' chosen' : chosen ? ' dim' : '')}
              style={{ animationDelay: `${80 + i * 70}ms` }} onClick={() => choose(p.id)}>
              <span className="picker-tile" aria-hidden="true">{p.label[0]}</span>
              <span className="txt"><b>{p.label}</b><small>{t('{amount} on it now', { amount: formatNaira(floats[p.id] ?? p.opening) })}</small></span>
              <span className="picker-check" aria-hidden="true"><Icon name="check" size={16} stroke={2.6} /></span>
              {props.lastPos === p.id && !chosen && <span className="tag">{t('Last used')}</span>}
            </button>
          ))}
        </div>
      </div>
    </main>
  );
}
