import { useEffect, useState } from 'react';
import { expectedFloats, formatNaira, liveEntries, openPending, posOf, summarizeDay, type Entry } from '@ledjah/ledger';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useLocation, useSearch } from 'wouter';
import { bookFor } from '../book';
import { dateLabel, shownInBook } from '../copy';
import { db, type StoredDay } from '../db';
import { renderDayBook, shareDayBook } from '../daybook';
import { useBusiness } from '../hooks';
import { t } from '../i18n';
import { namedDayPos } from '../pos';
import { Drawer, Icon, TopBar, useToast } from '../ui';
import { BottomNav, EntryRow } from './Today';

/** Every page, newest first, with its charges and profit. */
export function History() {
  const pages = useLiveQuery(async () => {
    const [days, entries] = await Promise.all([db.days.orderBy('pageNo').reverse().toArray(), db.entries.toArray()]);
    return days.map((d) => ({ day: d, s: summarizeDay(d, entries) }));
  }, []);

  return (
    <main className="screen tabbed">
      <div className="intro" style={{ paddingTop: 24 }}>
        <h1 className="title">{t('History')}</h1>
        <p className="sub">{t('Every page of your book. Open one to see its entries or share its day book.')}</p>
      </div>
      <div className="pad" style={{ paddingTop: 14 }}>
        <div className="card" style={{ padding: '0 14px' }}>
          {pages?.length === 0 && <p className="empty">{t('No pages yet.')}</p>}
          {pages?.map(({ day, s }) => (
            <Link key={day.id} href={`/history/${day.id}`} className="list-item tall">
              <span className="main">
                <span className="name">{dateLabel(day.date)}</span>
                <span className="meta">{t('Page {n}', { n: day.pageNo })} · {t('{n} entries', { n: s.count })}</span>
              </span>
              <span className="end">
                <span className="amt">{formatNaira(s.profit)}</span>
                <span className={`badge ${day.closedAt ? 'badge-gray' : 'badge-lemon'}`}>{day.closedAt ? t('Closed') : t('Open')}</span>
              </span>
            </Link>
          ))}
        </div>
      </div>
      <div className="grow" style={{ minHeight: 24 }} />
      <BottomNav current="history" />
    </main>
  );
}

/** One page: its numbers, every entry, and the day book to share. */
export function DayBook({ id }: { id: string }) {
  const business = useBusiness();
  const [, navigate] = useLocation();
  // Arriving from "Sign off page N": open the day book straight away, and go on to the next page after.
  const justSigned = new URLSearchParams(useSearch()).get('share') === '1';
  const data = useLiveQuery(async () => {
    const day = await db.days.get(id);
    if (!day) return null;
    const entries = await bookFor(id);
    return { day, entries };
  }, [id]);
  const [open, setOpen] = useState(justSigned);

  if (data === undefined || business === undefined) return <main className="screen" />;
  if (data === null) {
    return <main className="screen"><TopBar back="/history" /><div className="intro"><h1 className="title">{t('Page not found')}</h1></div></main>;
  }
  const { day, entries } = data;
  const s = summarizeDay(day, entries);
  const pos = namedDayPos(day, business);
  const floats = expectedFloats(day, entries);
  const pendingCount = openPending(entries).filter((e) => e.dayId === day.id).length;
  const live = liveEntries(entries).filter((e) => e.dayId === day.id && shownInBook(e)).reverse();
  const posLabel = pos.length > 1 ? (e: Entry) => pos.find((p) => p.id === posOf(day, e))?.label : undefined;

  const rows: Array<[string, string, string?]> = [
    [t('Opening cash'), formatNaira(day.openingCash)],
    ...pos.map((p): [string, string] => [pos.length > 1 ? `${t('Opening')} · ${p.label}` : t('Opening POS balance'), formatNaira(p.opening)]),
    [t('Charges'), formatNaira(s.charges)],
    ...(s.fees ? [[t('POS fees'), formatNaira(-s.fees)] as [string, string]] : []),
    ...(s.expenses ? [[t('Expenses'), formatNaira(-s.expenses)] as [string, string]] : []),
    [t('Profit today'), formatNaira(s.profit), 'profit'],
    ...(s.missing ? [[t('Missing money'), formatNaira(-s.missing), 'missing'] as [string, string, string]] : []),
    [day.closedAt ? t('Closing cash') : t('Cash now'), formatNaira(day.closedAt ? day.closingCash ?? 0 : s.expectedCash)],
    ...pos.map((p): [string, string] => [
      (day.closedAt ? t('Closing') : t('Now')) + ' · ' + (pos.length > 1 ? p.label : t('POS balance')),
      formatNaira(day.closedAt ? p.closing ?? 0 : floats[p.id] ?? 0),
    ]),
  ];

  return (
    <main className="screen">
      <TopBar back="/history" label={t('Page {n}', { n: day.pageNo })} />
      <div className="intro" style={{ paddingTop: 16 }}>
        <h1 className="title">{dateLabel(day.date)}</h1>
        <p className="sub">{day.closedAt ? t('Closed and balanced.') : t('This page is still open.')}</p>
      </div>
      <div className="pad" style={{ paddingTop: 18 }}>
        <div className="card card-pad">
          {rows.map(([k, v, kind]) => (
            <div className="line" key={k}>
              <span className="label">{k}</span>
              <span className="value" style={kind === 'profit' ? { fontSize: 18, fontWeight: 700, color: s.profit < 0 ? 'var(--red)' : 'var(--green)' }
                : kind === 'missing' ? { color: 'var(--red)' } : undefined}>{v}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="section-label">{t('Entries')} · {live.length}</div>
      <div className="pad">
        <div className="card" style={{ padding: '0 14px' }}>
          {live.length === 0 ? <p className="empty">{t('No entries')}</p>
            : live.map((e) => <EntryRow key={e.id} e={e} open={e.status === 'pending'} pos={posLabel?.(e)} readOnly />)}
        </div>
      </div>
      <div className="actions sticky-actions">
        <button type="button" className="btn" onClick={() => setOpen(true)}><Icon name="share" stroke={2} />{t('Share day book')}</button>
      </div>

      <DayBookDrawer open={open} day={day} entries={entries} pending={pendingCount}
        title={justSigned ? t('Page {n} signed off', { n: day.pageNo }) : t('Day book')}
        intro={justSigned ? t('Share the day book now, or find it later in History.') : undefined}
        onClose={() => { setOpen(false); if (justSigned) navigate('/'); }} />
    </main>
  );
}

/** The day book as a picture, with Share and Download. */
export function DayBookDrawer(props: {
  open: boolean; day: StoredDay; entries: Entry[]; pending: number; title: string; intro?: string; onClose: () => void;
}) {
  const business = useBusiness();
  const toast = useToast();
  const [preview, setPreview] = useState<{ url: string; canvas: HTMLCanvasElement } | null>(null);
  useEffect(() => {
    if (!props.open || business === undefined) return;
    let gone = false;
    let url = '';
    void renderDayBook({ day: props.day, entries: props.entries, business, pending: props.pending }).then(async (canvas) => {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
      if (!blob || gone) return;
      url = URL.createObjectURL(blob);
      setPreview({ url, canvas });
    });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); setPreview(null); };
    // Drawn once each time the drawer opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, business === undefined]);

  return (
    <Drawer open={props.open} onClose={props.onClose} title={props.title}>
      {props.intro && <p className="small" style={{ margin: 0 }}>{props.intro}</p>}
      <div className="receipt-preview">
        {preview ? <img src={preview.url} alt={t('Day book')} /> : <span className="small">{t('Preparing…')}</span>}
      </div>
      <button type="button" className="btn" disabled={!preview} onClick={async () => {
        if (!preview) return;
        const r = await shareDayBook(preview.canvas, props.day, 'share');
        if (r === 'downloaded') toast({ text: t('Day book saved') });
      }}><Icon name="share" stroke={2} />{t('Share')}</button>
      <button type="button" className="btn btn-secondary" disabled={!preview} onClick={async () => {
        if (!preview) return;
        await shareDayBook(preview.canvas, props.day, 'download');
        toast({ text: t('Day book saved') });
      }}>{t('Download')}</button>
    </Drawer>
  );
}
