import { useEffect, useRef, useState } from 'react';
import { expectedFloats, formatNaira, liveEntries, posOf, type Entry, type Kobo } from '@ledjah/ledger';
import { Link, useLocation } from 'wouter';
import { startDay, suggestedOpening } from '../book';
import { calendarDaysBetween, dateLabel, entryLabel, shownInBook, timeLabel } from '../copy';
import { t } from '../i18n';
import { useBilling, useBook, useBusiness, useLatestDay, useOpenPending, type Book } from '../hooks';
import { isStale } from './ClosePrompt';
import { namedDayPos, posAccounts, posName } from '../pos';
import type { Billing, StoredDay } from '../db';
import { AmountDisplay, Brand, Icon, Logo, NumberPad, TYPE_ICON, TopBar, useAmount } from '../ui';

/** "23 coins left" (1 coin = 1 working day), "5 free days left" in the free trial, or "Buy coins" once they run out. */
export function daysLeftLabel(b: Billing, now = new Date()): string {
  if (b.inTrial) {
    const free = Math.max(calendarDaysBetween(now, new Date(b.trialEndsAt)), 1);
    // Bought days start once the free trial ends, so count both.
    if (b.daysRemaining > 0) return t('{n} free days + {c} coins', { n: free, c: b.daysRemaining });
    return free === 1 ? t('1 free day left') : t('{n} free days left', { n: free });
  }
  if (b.daysRemaining > 0) return b.daysRemaining === 1 ? t('1 coin left') : t('{n} coins left', { n: b.daysRemaining });
  return t('Buy coins');
}

export function Today({ day }: { day: StoredDay }) {
  const book = useBook(day.id);
  const billing = useBilling();
  const business = useBusiness();
  if (!book) return <main className="screen" />;
  const { summary } = book;
  const openIds = new Set(book.pending.map((e) => e.id));
  const shown = liveEntries(book.entries).filter((e) => e.dayId === day.id && shownInBook(e)).reverse();
  const limited = billing?.limited ?? false;
  const pos = namedDayPos(day, business);
  const floats = expectedFloats(day, book.entries);
  const posLabel = pos.length > 1 ? (e: Entry) => pos.find((p) => p.id === posOf(day, e))?.label : undefined;
  const stale = isStale(day);

  return (
    <main className="screen tabbed">
      <header className="pad row-between" style={{ paddingTop: 16 }}>
        <div className="brand today-head">
          <span className="phone-only" style={{ display: 'flex' }}><Logo /></span>
          <span style={{ display: 'flex', flexDirection: 'column' }}>
            <span className="date" style={{ fontSize: 14, fontWeight: 600 }}>{dateLabel(day.date)}</span>
            {business?.name && business.name !== 'My POS' && (
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>{business.name}</span>
            )}
          </span>
        </div>
        {billing && (
          <span className="phone-only"><CoinChip billing={billing} /></span>
        )}
      </header>

      {stale && (
        <div className="pad" style={{ paddingTop: 14 }}>
          <div className="stale-banner" role="alert">
            <Icon name="clock" size={18} />
            <span>
              <b>{t("You haven't closed {date}", { date: dateLabel(day.date) })}</b>
              <span>{t('Close page {n} before you start a new day.', { n: day.pageNo })}</span>
            </span>
          </div>
        </div>
      )}

      <div className="today-body">
      <div className="pad col-a" style={{ paddingTop: 16 }}>
        <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span className="row-between">
            <span className="small">{t('Charges today')}</span>
            <span className="page-tag">{t('Page {n}', { n: day.pageNo })}</span>
          </span>
          <span className="hero-amount">{formatNaira(summary.charges)}</span>
          <div className="split">
            <span><span className="k">{t('Cash')}</span><span className="v">{formatNaira(summary.expectedCash)}</span></span>
            <span><span className="k">{t('POS balance')}</span><span className="v">{formatNaira(summary.expectedFloat)}</span></span>
          </div>
          {pos.length > 1 && (
            <div className="pos-split">
              {pos.map((p) => (
                <span key={p.id}><span className="pos-dot" />{p.label}<b>{formatNaira(floats[p.id] ?? 0)}</b></span>
              ))}
            </div>
          )}
          <Link href="/balances" className="update-bal">{t('Update cash or POS balance')}</Link>
        </div>
        <Link href="/close" className="btn-close-day close-cta desk-only"><Icon name="lock" size={16} stroke={2} />{t('Close day')}</Link>
      </div>

      <div className="col-b">
      <div className="pad row-between" style={{ paddingTop: 18, paddingBottom: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>{t('Entries')}{summary.count > 0 && <span className="c-faint"> · {shown.length}</span>}</span>
        <Link href="/history" className="link-btn">{t('Past days')}</Link>
      </div>

      <div className="pad grow">
        <div className="card" style={{ padding: '0 14px' }}>
          {shown.length === 0 ? (
            <p className="empty">{t('No entries yet. Tap New entry when a customer comes.')}</p>
          ) : (
            shown.map((e) => <EntryRow key={e.id} e={e} open={openIds.has(e.id)} pos={posLabel?.(e)} />)
          )}
        </div>
      </div>
      </div>
      </div>
      <div className="grow phone-only" />

      <div className="dock dock-2">
        {stale ? (
          <Link href="/close" className="btn btn-amber"><Icon name="lock" stroke={2} />{t('Close page {n}', { n: day.pageNo })}</Link>
        ) : (
          <>
            <Link href={limited ? '/trial-ended' : '/new'} className="btn"><Icon name="plus" stroke={2.2} />{t('New entry')}</Link>
            <Link href="/close" className="btn-close-day"><Icon name="lock" size={16} stroke={2} />{t('Close day')}</Link>
          </>
        )}
      </div>
      <BottomNav current="today" />
    </main>
  );
}

/** Days the agent can still work: free days left in the trial, or coins (1 coin = 1 working day). */
function chipCount(b: Billing, now = new Date()): number {
  if (b.inTrial) return Math.max(calendarDaysBetween(now, new Date(b.trialEndsAt)), 1);
  return b.daysRemaining;
}

/** The coin chip: a coin and a number; tap for what it means and to buy more. */
export function CoinChip({ billing, up }: { billing: Billing; up?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const n = chipCount(billing);
  const low = !billing.inTrial && billing.daysRemaining <= 3;
  const free = billing.inTrial ? n : 0;
  return (
    <span className="coin-wrap" ref={ref}>
      <button type="button" className={'days-chip coin-chip' + (low ? ' low' : '')} aria-expanded={open}
        aria-label={daysLeftLabel(billing)} onClick={() => setOpen(!open)}>
        <CoinIcon />{n}
      </button>
      {open && (
        <div className={'popover' + (up ? ' up' : '')} role="dialog" aria-label={daysLeftLabel(billing)}>
          <b>{billing.inTrial ? t('Free trial') : t('Your coins')}</b>
          {billing.inTrial ? (
            <p>{free === 1 ? t('1 free day left in your free trial.') : t('{n} free days left in your free trial.', { n: free })}
              {billing.daysRemaining > 0 && <> {t('You also have {c} coins for after.', { c: billing.daysRemaining })}</>}</p>
          ) : (
            <p>{billing.daysRemaining === 1 ? t('1 coin left.') : t('{n} coins left.', { n: billing.daysRemaining })} {t('1 coin covers one day you write entries.')}</p>
          )}
          {low && <p className="c-amber">{t("Running low. Buy more so your book doesn't stop.")}</p>}
          <p className="small">{t('₦50 a coin. Coins never expire.')}</p>
          <Link href="/buy" className="btn btn-lemon popover-btn" onClick={() => setOpen(false)}>{t('Buy coins')}</Link>
        </div>
      )}
    </span>
  );
}

function CoinIcon() {
  return (
    <svg className="coin-icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="#0F1A14" />
      <circle cx="12" cy="12" r="7.2" fill="none" stroke="#E2F36B" strokeWidth="1.4" opacity="0.55" />
      <path d="M10 8.2v7.2l4.8-3.7" fill="none" stroke="#E2F36B" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** One line of the book. Pending ones still open link to their detail page. */
export function EntryRow({ e, open, pos, readOnly }: { e: Entry; open: boolean; pos?: string; readOnly?: boolean }) {
  const pending = e.status === 'pending';
  const tone = pending ? 'tile-amber' : e.type === 'adjustment' ? (e.adjustmentReason === 'extra' ? 'tile-green' : 'tile-red')
    : e.type === 'expense' || e.type.startsWith('move') ? 'tile-gray' : 'tile-green';
  let amount = formatNaira(e.amount);
  let meta: { text: string; cls: string };
  if (pending) meta = open ? { text: t('Pending'), cls: 'c-amber' } : { text: t('Settled'), cls: 'c-faint' };
  else if (e.type === 'expense') { amount = formatNaira(-e.amount); meta = { text: t('Expense'), cls: 'c-faint' }; }
  else if (e.type === 'adjustment') {
    const delta = (e.cashDelta ?? 0) + (e.floatDelta ?? 0);
    amount = formatNaira(delta, { sign: true });
    meta = { text: e.cashDelta ? t('Cash') : pos ?? t('POS balance'), cls: 'c-faint' };
  } else if (e.charge > 0) meta = { text: formatNaira(e.charge, { sign: true }), cls: 'c-green' };
  else meta = { text: t('No charge'), cls: 'c-faint' };

  const body = (
    <>
      <span className={`tile ${tone}`}><Icon name={pending ? 'clock' : TYPE_ICON[e.type]} size={17} /></span>
      <span className="main">
        <span className="name">{entryLabel(e)}</span>
        <span className="meta">
          {timeLabel(e.createdAt)}{pos && e.type !== 'expense' && e.type !== 'adjustment' ? ` · ${pos}` : ''}{e.chargeCustom ? ` · ${t('custom charge')}` : ''}
        </span>
      </span>
      <span className="end"><span className="amt">{amount}</span><span className={`meta ${meta.cls}`} style={{ fontWeight: 500 }}>{meta.text}</span></span>
    </>
  );
  return pending && open && !readOnly
    ? <Link href={`/pending/${e.id}`} className="list-item">{body}</Link>
    : <div className="list-item">{body}</div>;
}

export function BottomNav({ current }: { current: 'today' | 'pending' | 'history' | 'settings' }) {
  const pending = useOpenPending();
  const billing = useBilling();
  const latest = useLatestDay();
  const stale = !!latest && !latest.closedAt && isStale(latest);
  const n = pending?.length ?? 0;
  return (
    <nav className="bottom-nav" aria-label={t('Main')}>
      {/* On a computer this bar becomes a sidebar with the brand, New entry and the coins left. */}
      <div className="side-brand desk-only"><Brand size={30} text={22} /></div>
      {stale
        ? <Link href="/close" className="btn btn-amber side-new desk-only"><Icon name="lock" stroke={2} />{t('Close page {n}', { n: latest!.pageNo })}</Link>
        : <Link href={billing?.limited ? '/trial-ended' : '/new'} className="btn side-new desk-only"><Icon name="plus" stroke={2.2} />{t('New entry')}</Link>}
      <Link href="/" aria-current={current === 'today' ? 'page' : undefined}><span className="nav-icon"><Icon name="book" size={22} /></span>{t('Today')}</Link>
      <Link href="/pending" aria-current={current === 'pending' ? 'page' : undefined}>
        <span className="nav-icon"><Icon name="clock" size={22} />{n > 0 && <span className="count">{n}</span>}</span>{t('Pending')}
      </Link>
      <Link href="/history" aria-current={current === 'history' ? 'page' : undefined}><span className="nav-icon"><Icon name="history" size={22} /></span>{t('History')}</Link>
      <Link href="/settings" aria-current={current === 'settings' ? 'page' : undefined}><span className="nav-icon"><Icon name="gear" size={22} /></span>{t('Settings')}</Link>
      {billing && (
        <div className="side-foot desk-only">
          <CoinChip billing={billing} up />
        </div>
      )}
    </nav>
  );
}

/** Start the next page: confirm yesterday's closing amounts (cash and each POS) or correct them. */
export function StartDay({ last }: { last: StoredDay }) {
  const business = useBusiness();
  const [opening, setOpening] = useState<{ cash: Kobo; floats: Record<string, Kobo> } | null>(null);
  const [editing, setEditing] = useState<string | null>(null); // 'cash' or a POS id
  const [, navigate] = useLocation();
  const accounts = posAccounts(business);
  const accountsKey = accounts.map((a) => a.id).join(',');
  // Worked out again if the POS list changes (e.g. while a restored book is still arriving).
  useEffect(() => { void suggestedOpening().then((o) => setOpening(o ?? { cash: 0, floats: {} })); }, [accountsKey]);
  if (!opening || business === undefined) return <main className="screen" />;

  if (editing) {
    const acct = accounts.find((a) => a.id === editing);
    return (
      <EditOpening
        title={editing === 'cash' ? t('How much cash do you have now?')
          : accounts.length > 1 && acct ? t("What's your {provider} balance now?", { provider: posName(acct) }) : t("What's your POS balance now?")}
        initial={editing === 'cash' ? opening.cash : opening.floats[editing] ?? 0}
        onCancel={() => setEditing(null)}
        onDone={(k) => {
          setOpening(editing === 'cash' ? { ...opening, cash: k } : { ...opening, floats: { ...opening.floats, [editing]: k } });
          setEditing(null);
        }}
      />
    );
  }

  const rows: Array<[string, string, Kobo]> = [
    ['cash', t('Cash'), opening.cash],
    ...accounts.map((a): [string, string, Kobo] => [a.id, accounts.length > 1 ? posName(a) : t('POS balance'), opening.floats[a.id] ?? 0]),
  ];
  return (
    <main className="screen tabbed">
      <header className="pad phone-only" style={{ paddingTop: 16 }}><Logo /></header>
      <div className="intro">
        <h1 className="title">{t('Start page {n}', { n: last.pageNo + 1 })}</h1>
        <p className="sub">{t("This is what you closed with on page {n}. Change it if it's different now.", { n: last.pageNo })}</p>
      </div>
      <div className="pad" style={{ paddingTop: 22 }}>
        <div className="card card-pad">
          {rows.map(([k, label, value]) => (
            <div className="line" key={k}>
              <span className="label">{label}</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className="value">{formatNaira(value)}</span>
                <button type="button" className="link-btn" onClick={() => setEditing(k)}>{t('Change')}</button>
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={async () => { await startDay(opening); navigate('/'); }}>{t('Start the day')}</button>
      </div>
      <BottomNav current="today" />
    </main>
  );
}

function EditOpening(props: { title: string; initial: Kobo; onCancel: () => void; onDone: (k: Kobo) => void }) {
  const amount = useAmount(props.initial);
  return (
    <main className="screen">
      <TopBar onBack={props.onCancel} />
      <div className="intro"><h1 className="title">{props.title}</h1></div>
      <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 96 }}><AmountDisplay kobo={amount.kobo} /></div>
      <NumberPad onPress={amount.press} />
      <div className="actions"><button type="button" className="btn" onClick={() => props.onDone(amount.kobo)}>{t('Done')}</button></div>
    </main>
  );
}

export type { Book };
