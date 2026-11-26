import { formatNaira, type Entry } from '@ledjah/ledger';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useLocation } from 'wouter';
import { reversePending, settlePending } from '../book';
import { calendarDaysBetween, dateTimeLabel, pendingShort, pendingTried, phoneLabel, waitLabel } from '../copy';
import { t } from '../i18n';
import { db, type StoredDay } from '../db';
import { useOpenPending } from '../hooks';
import { buzz, Icon, TopBar, useToast } from '../ui';
import { BottomNav } from './Today';

interface Settled { entry: Entry; how: 'came' | 'reversed'; at: string }

/** Pending items closed in the last 7 days, newest first. */
function useSettledThisWeek(): Settled[] | undefined {
  return useLiveQuery(async () => {
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const links = await db.entries.where('linkId').notEqual('').toArray();
    const closing = links.filter((l) => (l.linkKind === 'settles' || l.linkKind === 'reverses') && l.createdAt >= since);
    const voided = new Set(links.filter((l) => l.linkKind === 'voids').map((l) => l.linkId));
    const out: Settled[] = [];
    for (const l of closing) {
      if (voided.has(l.id)) continue;
      const p = await db.entries.get(l.linkId!);
      if (p) out.push({ entry: p, how: l.linkKind === 'settles' ? 'came' : 'reversed', at: l.createdAt });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }, []);
}

const who = (e: Entry) => (e.customerPhone ? phoneLabel(e.customerPhone) : t('Customer'));
const waitTone = (iso: string) => (calendarDaysBetween(new Date(iso), new Date()) >= 3 ? 'badge-red' : 'badge-amber');

export function Pending() {
  const pending = useOpenPending();
  const settled = useSettledThisWeek();
  const total = pending?.reduce((s, p) => s + p.amount, 0) ?? 0;
  const open = [...(pending ?? [])].reverse(); // newest first

  return (
    <main className="screen tabbed">
      <div className="intro" style={{ paddingTop: 24 }}><h1 className="title">{t('Pending')}</h1></div>
      <div className="pad" style={{ paddingTop: 14 }}>
        <div className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="small">{t('Waiting to come in')}</span>
          <span style={{ fontSize: 32, fontWeight: 600, letterSpacing: '-0.03em' }}>{formatNaira(total)}</span>
          <span className="small">
            {open.length === 0 ? t('Nothing pending')
              : open.length === 1 ? t('1 transaction · not counted in your book yet')
              : t('{n} transactions · not counted in your book yet', { n: open.length })}
          </span>
        </div>
      </div>

      {open.length > 0 && (
        <>
          <div className="section-label">{t('Open')}</div>
          <div className="pad">
            <div className="card" style={{ padding: '0 14px' }}>
              {open.map((p) => (
                <Link key={p.id} href={`/pending/${p.id}`} className="list-item tall">
                  <span className="main"><span className="name">{who(p)}</span><span className="meta">{pendingShort(p)}</span><span className="meta when">{dateTimeLabel(p.createdAt)}</span></span>
                  <span className="end"><span className="amt">{formatNaira(p.amount)}</span><span className={`badge ${waitTone(p.createdAt)}`}>{waitLabel(p.createdAt)}</span></span>
                </Link>
              ))}
            </div>
          </div>
        </>
      )}

      {settled && settled.length > 0 && (
        <>
          <div className="section-label">{t('Settled this week')}</div>
          <div className="pad">
            <div className="card" style={{ padding: '0 14px' }}>
              {settled.map((s) => (
                <div key={s.entry.id} className="list-item tall">
                  <span className="main">
                    <span className="name">{who(s.entry)}</span>
                    <span className="meta">{s.how === 'reversed' ? t('Reversed to customer') : t('Came in')}</span>
                    <span className="meta when">{dateTimeLabel(s.at)}</span>
                  </span>
                  <span className="end"><span className="amt">{formatNaira(s.entry.amount)}</span><span className="badge badge-gray">{t('Done')}</span></span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      <div className="grow" style={{ minHeight: 24 }} />
      <BottomNav current="pending" />
    </main>
  );
}

/** One pending transaction: what happened, and the two ways it ends. */
export function PendingDetail({ id, openDay }: { id: string; openDay: StoredDay | null }) {
  const pending = useOpenPending();
  const toast = useToast();
  const [, navigate] = useLocation();
  if (!pending) return <main className="screen" />;
  const p = pending.find((e) => e.id === id);
  if (!p) {
    return (
      <main className="screen">
        <TopBar back="/pending" />
        <div className="intro"><h1 className="title">{t('This one is settled')}</h1><p className="sub">{t("It's no longer pending.")}</p></div>
      </main>
    );
  }
  const name = who(p);
  const isCash = p.type === 'withdrawal';
  const tel = p.customerPhone?.replace(/[^0-9+]/g, '');

  return (
    <main className="screen">
      <TopBar back="/pending" />
      <div style={{ padding: '22px 20px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span className={`badge ${waitTone(p.createdAt)}`} style={{ alignSelf: 'flex-start' }}>{t('Pending')} · {waitLabel(p.createdAt)}</span>
        <span className="hero-amount">{formatNaira(p.amount)}</span>
        <span style={{ fontSize: 15, color: 'var(--muted)', lineHeight: 1.3 }}>
          {pendingTried(p, p.customerPhone ? name : t('The customer'))} {isCash ? t("The money hasn't reached your POS.") : t("It hasn't gone through yet.")}
        </span>
      </div>
      <div className="pad" style={{ paddingTop: 20 }}>
        <div className="card card-pad">
          <div className="line"><span className="label">{t('Customer')}</span><span className="value sm">{p.customerPhone ? phoneLabel(p.customerPhone) : t('No phone saved')}</span></div>
          <div className="line"><span className="label">{t('Saved')}</span><span className="value sm">{dateTimeLabel(p.createdAt)}</span></div>
          <div className="line"><span className="label">{t('Charge')}</span><span className="value sm">{p.charge > 0 ? t('{amount} when it comes in', { amount: formatNaira(p.charge) }) : t('No charge')}</span></div>
        </div>
      </div>
      <p className="note">
        <span><Icon name="info" size={16} /></span>
        {openDay
          ? `${t("When it comes in, Ledjah adds it to today's page.")}${isCash ? ` ${t('Then give the customer the cash.')}` : ''}`
          : t("Start today's page first. Then Ledjah can add it when it comes in.")}
      </p>
      <div className="actions" style={{ paddingTop: 16 }}>
        <button type="button" className="btn" disabled={!openDay} onClick={async () => {
          if (!openDay) return;
          await settlePending(p.id, openDay.id); buzz(); toast({ text: t("Added to today's page") }); navigate('/pending');
        }}><Icon name="check" stroke={2.2} />{t('The money came in')}</button>
        <button type="button" className="btn btn-secondary" disabled={!openDay} onClick={async () => {
          if (!openDay) return;
          await reversePending(p.id, openDay.id); buzz(); toast({ text: t('Closed. Nothing changed.') }); navigate('/pending');
        }}>{t('It was reversed to the customer')}</button>
        {tel && <a className="btn-text" href={`tel:${tel}`}><Icon name="phone" size={16} />{t('Call {name}', { name })}</a>}
      </div>
    </main>
  );
}
