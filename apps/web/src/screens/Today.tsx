import { useEffect, useState } from 'react';
import { formatNaira, liveEntries, type Entry, type Kobo } from '@ledjah/ledger';
import { Link, useLocation } from 'wouter';
import { startDay, suggestedOpening } from '../book';
import { dateLabel, entryLabel, timeLabel } from '../copy';
import { useBook, useOpenPending, type Book } from '../hooks';
import type { StoredDay } from '../db';
import { AmountDisplay, Icon, Logo, NumberPad, TYPE_ICON, TopBar, useAmount } from '../ui';

export function Today({ day }: { day: StoredDay }) {
  const book = useBook(day.id);
  if (!book) return <main className="screen" />;
  const { summary } = book;
  const openIds = new Set(book.pending.map((e) => e.id));
  const shown = liveEntries(book.entries).filter((e) => e.dayId === day.id).reverse();

  return (
    <main className="screen">
      <header className="pad" style={{ paddingTop: 16, display: 'flex', alignItems: 'center', gap: 10 }}>
        <Logo />
        <span style={{ display: 'flex', flexDirection: 'column' }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>{dateLabel(day.date)}</span>
          <span className="small" style={{ fontSize: 13 }}>Page {day.pageNo}</span>
        </span>
      </header>

      <div className="pad" style={{ paddingTop: 16 }}>
        <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span className="small">Charges today</span>
          <span className="hero-amount">{formatNaira(summary.charges)}</span>
          <div className="split">
            <span><span className="k">Cash</span><span className="v">{formatNaira(summary.expectedCash)}</span></span>
            <span><span className="k">POS balance</span><span className="v">{formatNaira(summary.expectedFloat)}</span></span>
          </div>
        </div>
      </div>

      <div className="pad row-between" style={{ paddingTop: 18, paddingBottom: 6 }}>
        <span style={{ fontSize: 15, fontWeight: 600 }}>Entries {summary.count > 0 && <span className="c-faint">· {summary.count}</span>}</span>
        <Link href="/close" className="link-btn">Close day</Link>
      </div>

      <div className="pad grow">
        <div className="card" style={{ padding: '0 14px' }}>
          {shown.length === 0 ? (
            <p className="empty">No entries yet. Tap New entry when a customer comes.</p>
          ) : (
            shown.map((e) => <EntryRow key={e.id} e={e} open={openIds.has(e.id)} />)
          )}
        </div>
      </div>

      <div className="pad" style={{ position: 'sticky', bottom: 64, padding: '12px 20px', background: 'var(--paper)' }}>
        <Link href="/new" className="btn"><Icon name="plus" stroke={2.2} />New entry</Link>
      </div>
      <BottomNav current="today" />
    </main>
  );
}

function EntryRow({ e, open }: { e: Entry; open: boolean }) {
  const pending = e.status === 'pending';
  const tone = pending ? 'tile-amber' : e.type === 'adjustment' ? (e.adjustmentReason === 'extra' ? 'tile-green' : 'tile-red')
    : e.type === 'expense' || e.type.startsWith('move') ? 'tile-gray' : 'tile-green';
  let amount = formatNaira(e.amount);
  let meta: { text: string; cls: string };
  if (pending) meta = open ? { text: 'Pending', cls: 'c-amber' } : { text: 'Settled', cls: 'c-faint' };
  else if (e.type === 'expense') { amount = formatNaira(-e.amount); meta = { text: 'Expense', cls: 'c-faint' }; }
  else if (e.type === 'adjustment') {
    const delta = (e.cashDelta ?? 0) + (e.floatDelta ?? 0);
    amount = formatNaira(delta, { sign: true });
    meta = { text: e.cashDelta ? 'Cash' : 'POS balance', cls: 'c-faint' };
  } else if (e.charge > 0) meta = { text: formatNaira(e.charge, { sign: true }), cls: 'c-green' };
  else meta = { text: 'No charge', cls: 'c-faint' };

  return (
    <div className="list-item">
      <span className={`tile ${tone}`}><Icon name={pending ? 'clock' : TYPE_ICON[e.type]} /></span>
      <span className="main">
        <span className="name">{entryLabel(e)}</span>
        <span className="meta">{timeLabel(e.createdAt)}{e.chargeCustom ? ' · custom charge' : ''}</span>
      </span>
      <span className="end"><span className="amt">{amount}</span><span className={`meta ${meta.cls}`} style={{ fontWeight: 500 }}>{meta.text}</span></span>
    </div>
  );
}

export function BottomNav({ current }: { current: 'today' | 'pending' | 'settings' }) {
  const pending = useOpenPending();
  const n = pending?.length ?? 0;
  return (
    <nav className="bottom-nav" aria-label="Main">
      <Link href="/" aria-current={current === 'today' ? 'page' : undefined}><span className="nav-icon"><Icon name="book" size={22} /></span>Today</Link>
      <Link href="/pending" aria-current={current === 'pending' ? 'page' : undefined}>
        <span className="nav-icon"><Icon name="clock" size={22} />{n > 0 && <span className="count">{n}</span>}</span>Pending
      </Link>
      <Link href="/settings" aria-current={current === 'settings' ? 'page' : undefined}><span className="nav-icon"><Icon name="gear" size={22} /></span>Settings</Link>
    </nav>
  );
}

/** Start the next page: confirm yesterday's closing amounts or correct them. */
export function StartDay({ last }: { last: StoredDay }) {
  const [opening, setOpening] = useState<{ cash: Kobo; float: Kobo } | null>(null);
  const [editing, setEditing] = useState<'cash' | 'float' | null>(null);
  const [, navigate] = useLocation();
  useEffect(() => { void suggestedOpening().then((o) => setOpening(o ?? { cash: 0, float: 0 })); }, []);
  if (!opening) return <main className="screen" />;

  if (editing) {
    return (
      <EditOpening
        title={editing === 'cash' ? 'Starting cash' : 'Starting POS balance'}
        initial={opening[editing]}
        onCancel={() => setEditing(null)}
        onDone={(k) => { setOpening({ ...opening, [editing]: k }); setEditing(null); }}
      />
    );
  }

  return (
    <main className="screen">
      <header className="pad" style={{ paddingTop: 16, display: 'flex', alignItems: 'center', gap: 10 }}><Logo /></header>
      <div className="intro">
        <h1 className="title">Start page {last.pageNo + 1}</h1>
        <p className="sub">This is what you closed with on page {last.pageNo}. Change it if it's different now.</p>
      </div>
      <div className="pad" style={{ paddingTop: 22 }}>
        <div className="card card-pad">
          {(['cash', 'float'] as const).map((k) => (
            <div className="line" key={k}>
              <span className="label">{k === 'cash' ? 'Cash' : 'POS balance'}</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span className="value">{formatNaira(opening[k])}</span>
                <button type="button" className="link-btn" onClick={() => setEditing(k)}>Change</button>
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={async () => { await startDay(opening); navigate('/'); }}>Start the day</button>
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
      <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><AmountDisplay kobo={amount.kobo} /></div>
      <NumberPad onPress={amount.press} />
      <div className="actions"><button type="button" className="btn" onClick={() => props.onDone(amount.kobo)}>Done</button></div>
    </main>
  );
}

export type { Book };
