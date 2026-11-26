import { useState } from 'react';
import { expectedFloats, formatNaira, summarizeDay } from '@ledjah/ledger';
import { Link, useLocation } from 'wouter';
import { updateBalance } from '../book';
import { useBook, useBusiness } from '../hooks';
import { t } from '../i18n';
import { namedDayPos } from '../pos';
import type { StoredDay } from '../db';
import { AmountDisplay, Icon, NumberPad, TopBar, useAmount, useToast } from '../ui';

/**
 * "Update cash or POS balance": for money that changed outside a transaction (funded the POS, took cash to
 * the bank). The agent types what they have now; the book records the difference without showing it.
 */
export function Balances({ day }: { day: StoredDay }) {
  const book = useBook(day.id);
  const business = useBusiness();
  if (!book) return <main className="screen" />;
  const floats = expectedFloats(day, book.entries);
  const pos = namedDayPos(day, business);
  const rows = [
    { href: '/balances/cash', label: t('Cash at hand'), amount: summarizeDay(day, book.entries).expectedCash, icon: 'cash' as const },
    ...pos.map((p) => ({ href: `/balances/${encodeURIComponent(p.id)}`, label: pos.length > 1 ? p.label : t('POS balance'), amount: floats[p.id] ?? 0, icon: 'card' as const })),
  ];
  return (
    <main className="screen">
      <TopBar close="/" />
      <div className="intro" style={{ paddingTop: 18 }}>
        <h1 className="title">{t('Update your balances')}</h1>
        <p className="sub">{t('Did money change without a customer? Like you funded your POS or took cash to the bank. Put what you have now.')}</p>
      </div>
      <div className="pad" style={{ paddingTop: 18 }}>
        <div className="card" style={{ padding: '0 14px' }}>
          {rows.map((r) => (
            <Link key={r.href} href={r.href} className="list-item big">
              <span className="tile lg tile-green"><Icon name={r.icon} size={19} /></span>
              <span className="main"><span className="name">{r.label}</span></span>
              <span className="end"><span className="amt">{formatNaira(r.amount)}</span></span>
              <span className="c-faint" style={{ display: 'flex' }}><Icon name="chevron" size={16} stroke={2} /></span>
            </Link>
          ))}
        </div>
      </div>
    </main>
  );
}

export function BalanceEdit({ day, account }: { day: StoredDay; account: string }) {
  const book = useBook(day.id);
  const business = useBusiness();
  if (!book) return <main className="screen" />;
  const pos = namedDayPos(day, business);
  const isCash = account === 'cash';
  const p = pos.find((x) => x.id === account);
  if (!isCash && !p) return <main className="screen"><TopBar back="/balances" /></main>;
  const current = isCash ? summarizeDay(day, book.entries).expectedCash : expectedFloats(day, book.entries)[account] ?? 0;
  return <BalanceForm key={account} day={day} isCash={isCash} posId={account} label={pos.length > 1 && p ? p.label : t('your POS')} current={current} />;
}

function BalanceForm(props: { day: StoredDay; isCash: boolean; posId: string; label: string; current: number }) {
  const amount = useAmount(props.current);
  const [busy, setBusy] = useState(false);
  const [, navigate] = useLocation();
  const toast = useToast();
  async function save() {
    setBusy(true);
    const changed = await updateBalance(props.day.id, props.isCash ? { side: 'cash' } : { side: 'float', posId: props.posId }, amount.kobo);
    toast({ text: changed ? t('Balance updated') : t('No change') });
    navigate('/');
  }
  return (
    <main className="screen">
      <TopBar back="/balances" />
      <div className="intro">
        <h1 className="title">{props.isCash ? t('How much cash do you have now?') : t('How much is on {pos} now?', { pos: props.label })}</h1>
        <p className="sub">{t('Your book says {amount}. Count it and type the real amount.', { amount: formatNaira(props.current) })}</p>
      </div>
      <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 96 }}><AmountDisplay kobo={amount.kobo} /></div>
      <NumberPad onPress={amount.press} />
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void save()}>{t('Save')}</button>
      </div>
    </main>
  );
}
