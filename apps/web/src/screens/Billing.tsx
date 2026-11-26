import { useEffect, useRef, useState } from 'react';
import { formatNaira, summarizeDay } from '@ledjah/ledger';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useLocation, useSearch } from 'wouter';
import { ApiError, getBilling, type ApiBilling } from '../api';
import { whenLabel } from '../copy';
import { t } from '../i18n';
import { db, setKV } from '../db';
import { useBilling, useSession } from '../hooks';
import { syncNow } from '../sync';
import { Brand, Choice, Icon, TopBar } from '../ui';

const DEFAULT_BUNDLES = [
  { days: 7, price_kobo: 35_000 },
  { days: 30, price_kobo: 150_000 },
  { days: 90, price_kobo: 420_000 },
];
const PER_DAY = 5_000; // ₦50, the price the bundles are measured against

/** What the agent got out of Ledjah so far, worked out from the book on this phone. */
function useStats() {
  return useLiveQuery(async () => {
    const [days, entries] = await Promise.all([db.days.toArray(), db.entries.toArray()]);
    let charges = 0;
    let missing = 0;
    for (const d of days) {
      const s = summarizeDay(d, entries);
      charges += s.charges;
      missing += s.missing;
    }
    return { charges, missing, closed: days.filter((d) => d.closedAt).length };
  }, []);
}

export function TrialEnded() {
  const stats = useStats();
  const billing = useBilling();
  const trialJustEnded = !billing || Date.now() - Date.parse(billing.trialEndsAt) < 7 * 86_400_000;
  return (
    <main className="screen">
      <div style={{ padding: '20px 20px 0' }}><Brand size={30} text={22} /></div>
      <div className="pad grow" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 22 }}>
        <div className="stack">
          <h1 className="title-xl" style={{ lineHeight: 1.15 }}>{trialJustEnded ? t('Your free trial is over') : t('Your coins have run out')}</h1>
          <p className="sub">{t('Buy coins to keep writing entries. Your book is safe: you can still see every page and close today.')}</p>
        </div>
        {stats && (
          <div className="card card-pad">
            <div className="card-head">{trialJustEnded ? t('Your free trial') : t('So far')}</div>
            <div className="line"><span className="label ink">{t('Charges recorded')}</span><span className="value">{formatNaira(stats.charges)}</span></div>
            <div className="line"><span className="label ink">{t('Missing money found')}</span><span className="value">{formatNaira(stats.missing)}</span></div>
            <div className="line"><span className="label ink">{t('Days closed')}</span><span className="value">{stats.closed}</span></div>
          </div>
        )}
      </div>
      <div className="actions" style={{ paddingTop: 0 }}>
        <Link href="/buy?from=trial" className="btn btn-lemon">{t('Buy coins')}</Link>
        <Link href="/" className="btn btn-secondary">{t('Not now')}</Link>
      </div>
    </main>
  );
}

/** Loads /v1/billing; keeps the last good answer while offline. */
function useServerBilling() {
  const session = useSession();
  const [data, setData] = useState<ApiBilling | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!session) return;
    getBilling(session.token).then(setData, (e) => setError(e instanceof ApiError && e.offline
      ? t("Can't reach Ledjah. Check your internet and try again.") : t('Something went wrong. Try again.')));
  }, [session]);
  return { session, data, error };
}

export function BuyDays() {
  const { data } = useServerBilling();
  const session = useSession();
  const bundles = data?.bundles?.length ? data.bundles : DEFAULT_BUNDLES;
  const [days, setDays] = useState(30);
  const from = new URLSearchParams(useSearch()).get('from');
  const chosen = bundles.find((b) => b.days === days) ?? bundles[0]!;

  return (
    <main className="screen">
      <TopBar back={from === 'trial' ? '/trial-ended' : '/'} />
      <div className="intro"><h1 className="title">{t('Buy coins')}</h1><p className="sub">{t("1 coin covers a day you write entries. Days you don't open cost nothing.")}</p></div>
      <div role="radiogroup" aria-label="Bundle" className="pad stack" style={{ paddingTop: 22 }}>
        {bundles.map((b) => {
          const perDay = b.price_kobo / b.days;
          const save = b.days * PER_DAY - b.price_kobo;
          const desc = save > 0
            ? t('About {amount} a coin · save {save}', { amount: formatNaira(Math.round(perDay / 100) * 100), save: formatNaira(save) })
            : t('{amount} a coin', { amount: formatNaira(perDay) });
          return <Choice key={b.days} checked={days === b.days} onSelect={() => setDays(b.days)} title={t('{n} coins', { n: b.days })} desc={desc} tag={b.days === 30 ? t('Popular') : undefined} />;
        })}
      </div>
      <div className="prices">{bundles.map((b) => <span key={b.days}>{t('{n} coins', { n: b.days })} {formatNaira(b.price_kobo)}</span>)}</div>
      <p className="small" style={{ margin: '18px 20px 0', lineHeight: 1.5 }}>{t("Coins never expire. They can't be refunded or turned into cash.")}</p>
      {!session && <p className="error">{t('Sign in with your phone number to buy coins.')}</p>}
      <div className="actions">
        <Link href={`/buy/pay/${chosen.days}`} className="btn" aria-disabled={!session} onClick={(e) => { if (!session) e.preventDefault(); }}
          style={session ? undefined : { opacity: 0.35 }}>{t('Pay {amount}', { amount: formatNaira(chosen.price_kobo) })}</Link>
      </div>
    </main>
  );
}

export function PayTransfer({ days }: { days: number }) {
  const { session, data, error } = useServerBilling();
  const [, navigate] = useLocation();
  const [copied, setCopied] = useState(false);
  const [waiting, setWaiting] = useState<'no' | 'yes' | 'timeout'>('no');
  const startDays = useRef<number | null>(null);
  const bundle = (data?.bundles?.length ? data.bundles : DEFAULT_BUNDLES).find((b) => b.days === days);
  const price = bundle?.price_kobo ?? days * PER_DAY;
  if (data && startDays.current === null) startDays.current = data.days_remaining;

  // After "I've sent it", check every few seconds until the days show up (the webhook adds them).
  useEffect(() => {
    if (waiting !== 'yes' || !session) return;
    let stop = false;
    const started = Date.now();
    const tick = async () => {
      if (stop) return;
      try {
        const b = await getBilling(session.token);
        if (b.days_remaining > (startDays.current ?? 0)) {
          await setKV('billing', {
            daysRemaining: b.days_remaining, inTrial: b.in_trial, trialEndsAt: b.trial_ends_at,
            inGrace: false, limited: b.limited, checkedAt: new Date().toISOString(),
          });
          void syncNow(); // entries held back while out of days can go up now
          const added = b.days_remaining - (startDays.current ?? 0);
          navigate(`/buy/done?added=${added}&total=${b.days_remaining}&paid=${price}&at=${encodeURIComponent(new Date().toISOString())}`);
          return;
        }
      } catch { /* offline: keep trying */ }
      if (Date.now() - started > 3 * 60_000) { setWaiting('timeout'); return; }
      window.setTimeout(tick, 4000);
    };
    void tick();
    return () => { stop = true; };
  }, [waiting, session, navigate, price]);

  const acct = data?.account;
  return (
    <main className="screen">
      <TopBar back="/buy" />
      <div className="intro"><h1 className="title">{t('Send {amount}', { amount: formatNaira(price) })}</h1><p className="sub">{t('Transfer from any bank app or USSD to your own Ledjah account.')}</p></div>
      <div className="pad" style={{ paddingTop: 22 }}>
        <div className="card card-pad">
          <div className="acct">
            <span className="small">{t('Account number')}</span>
            <div className="row-between">
              <span className="acct-no">{acct ? groupAccount(acct.number) : '··· ··· ····'}</span>
              <button type="button" className="copy-btn" disabled={!acct} onClick={async () => {
                if (!acct) return;
                try { await navigator.clipboard.writeText(acct.number); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { /* no clipboard */ }
              }}>{copied ? t('Copied') : t('Copy')}</button>
            </div>
          </div>
          <div className="line"><span className="label">{t('Bank')}</span><span className="value sm">{acct?.bank ?? '…'}</span></div>
          <div className="line"><span className="label">{t('Account name')}</span><span className="value sm">{acct?.name ?? '…'}</span></div>
          <div className="line"><span className="label">{t('Amount')}</span><span className="value sm">{formatNaira(price)}</span></div>
        </div>
      </div>
      <p className="note"><span><Icon name="info" size={16} /></span>{t('This account is only for you. Save it as a beneficiary. Coins are added on their own once the money arrives.')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {waiting === 'timeout' && <p className="error" role="status">{t("We haven't seen it yet. Transfers can take a few minutes. Your coins are added on their own when it arrives.")}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={!acct || waiting === 'yes'} onClick={() => setWaiting('yes')}>
          {waiting === 'yes' ? t('Waiting for your transfer…') : waiting === 'timeout' ? t('Check again') : t("I've sent it")}
        </button>
      </div>
    </main>
  );
}

export function PaySuccess() {
  const q = new URLSearchParams(useSearch());
  const added = Number(q.get('added') ?? 0);
  const total = Number(q.get('total') ?? added);
  const paid = Number(q.get('paid') ?? 0);
  const at = q.get('at') ?? new Date().toISOString();
  return (
    <main className="screen">
      <div className="pad grow" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 22 }}>
        <span className="mark"><Icon name="check" size={30} stroke={2.4} /></span>
        <div className="stack">
          <h1 className="title-xl">{t('{n} coins added', { n: added })}</h1>
          <p className="sub">{t("You have {n} coins. We'll remind you when 3 are left.", { n: total })}</p>
        </div>
        <div className="card card-pad">
          <div className="line"><span className="label">{t('Paid')}</span><span className="value">{formatNaira(paid)}</span></div>
          <div className="line"><span className="label">{t('From')}</span><span className="value">{t('Bank transfer')}</span></div>
          <div className="line"><span className="label">{t('Received')}</span><span className="value">{whenLabel(at)}</span></div>
        </div>
      </div>
      <div className="actions" style={{ paddingTop: 0 }}><Link href="/" className="btn">{t('Back to my book')}</Link></div>
    </main>
  );
}

/** 7812345678 → 781 234 5678 */
function groupAccount(n: string): string {
  return n.length === 10 ? `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}` : n;
}
