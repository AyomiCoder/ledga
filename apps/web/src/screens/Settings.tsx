import { useEffect, useState } from 'react';
import { formatNaira, naira, type RateCard, type RateCardKind } from '@ledjah/ledger';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useLocation } from 'wouter';
import { addPos, removePos, saveRateCards } from '../book';
import { ApiError, SMS_ENABLED, logout, renameBusiness, setPassword } from '../api';
import { syncNow, unsyncedCount } from '../sync';
import { ageLabel, LANGUAGES, phoneLabel, PROVIDER_LABEL, providerLabel } from '../copy';
import { db, getKV, setKV, type Language, type Provider } from '../db';
import { newPosId, posAccounts, posName } from '../pos';
import { t } from '../i18n';
import { useBilling, useBusiness, useRateCards, useSession } from '../hooks';
import { Choice, Drawer, Icon, Segmented, TopBar, useToast } from '../ui';
import { BottomNav, daysLeftLabel } from './Today';

export function Settings() {
  const business = useBusiness();
  const session = useSession();
  const billing = useBilling();
  const language = useLiveQuery(async () => (await getKV('language')) ?? 'en', []);
  const sync = useLiveQuery(async () => (await getKV('sync')) ?? null, []);
  const [drawer, setDrawer] = useState<'language' | 'pos' | 'name' | 'password' | 'signout' | null>(null);
  const accounts = posAccounts(business);
  const linkRow = { textDecoration: 'none', color: 'inherit' } as const;
  const linkEnd = { display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600, fontSize: 14 } as const;

  return (
    <main className="screen tabbed">
      <div className="intro" style={{ paddingTop: 24 }}><h1 className="title">{t('Settings')}</h1></div>
      <div className="pad grow" style={{ paddingTop: 14 }}>
        <div className="card card-pad">
          <button type="button" className="line line-btn" onClick={() => setDrawer('name')}>
            <span className="label">{t('Business')}</span>
            <span className="c-green" style={linkEnd}>{business?.name}<Icon name="chevron" size={16} stroke={2} /></span>
          </button>
          <button type="button" className="line line-btn" onClick={() => setDrawer('pos')}>
            <span className="label">{t('Your POS')}</span>
            <span className="c-green" style={linkEnd}>{accounts.map(posName).join(', ')}<Icon name="chevron" size={16} stroke={2} /></span>
          </button>
          {session && <div className="line"><span className="label">{t('Phone')}</span><span className="value">{phoneLabel(session.phone)}</span></div>}
          {session && (
            <button type="button" className="line line-btn" onClick={() => setDrawer('password')}>
              <span className="label">{t('Password')}</span>
              <span className="c-green" style={linkEnd}>{t('Change')}<Icon name="chevron" size={16} stroke={2} /></span>
            </button>
          )}
          <button type="button" className="line line-btn" onClick={() => setDrawer('language')}>
            <span className="label">{t('Language')}</span>
            <span className="c-green" style={linkEnd}>{LANGUAGES.find((l) => l.id === language)?.name}<Icon name="chevron" size={16} stroke={2} /></span>
          </button>
          <Link href="/settings/charges" className="line" style={linkRow}>
            <span className="label">{t('Charges')}</span>
            <span className="c-green" style={linkEnd}>{t('Edit')}<Icon name="chevron" size={16} stroke={2} /></span>
          </Link>
          {billing && (
            <Link href="/buy" className="line" style={linkRow}>
              <span className="label">{daysLeftLabel(billing)}</span>
              <span className="c-green" style={linkEnd}>{t('Buy coins')}<Icon name="chevron" size={16} stroke={2} /></span>
            </Link>
          )}
        </div>
        {session && (
          <button type="button" className="btn btn-secondary sign-out" onClick={() => setDrawer('signout')}>{t('Sign out')}</button>
        )}
        <p className="small" style={{ textAlign: 'center', marginTop: 24 }}>
          {!session ? t('Your book is saved on this phone.')
            : sync?.lastSyncedAt ? `${t('Your book is saved on this phone and backed up')} · ${ageLabel(sync.lastSyncedAt)}`
            : t('Your book is saved on this phone. It backs up when you are online.')}
        </p>
      </div>
      <BottomNav current="settings" />

      <Drawer open={drawer === 'language'} onClose={() => setDrawer(null)} title={t('Choose your language')}>
        {language && <LanguageList bare value={language} onChange={(l) => { void setKV('language', l); setDrawer(null); }} />}
      </Drawer>
      <Drawer open={drawer === 'pos'} onClose={() => setDrawer(null)} title={t('Your POS')}>
        <PosManager />
      </Drawer>
      <Drawer open={drawer === 'name'} onClose={() => setDrawer(null)} title={t("What's your business called?")}>
        <RenameBusiness onDone={() => setDrawer(null)} />
      </Drawer>
      <Drawer open={drawer === 'password'} onClose={() => setDrawer(null)} title={t('Change password')}>
        <ChangePassword onDone={() => setDrawer(null)} />
      </Drawer>
      <Drawer open={drawer === 'signout'} onClose={() => setDrawer(null)} title={t('Sign out?')}>
        <SignOut onCancel={() => setDrawer(null)} />
      </Drawer>
    </main>
  );
}

/** Renames the business on the phone, and on the server when online. */
function RenameBusiness({ onDone }: { onDone: () => void }) {
  const business = useBusiness();
  const session = useSession();
  const toast = useToast();
  const [name, setName] = useState(business?.name === 'My POS' ? '' : business?.name ?? '');
  const [error, setError] = useState('');
  return (
    <>
      <div className="field">
        <label htmlFor="biz-name">{t('Business name')}</label>
        <input id="biz-name" className="input" value={name} maxLength={60} placeholder={t('e.g. Chinedu POS')} onChange={(e) => setName(e.target.value)} />
      </div>
      {error && <p className="error" style={{ padding: 0 }}>{error}</p>}
      <button type="button" className="btn" disabled={!name.trim()} onClick={async () => {
        setError('');
        // Saved on the phone straight away; the server is told now, or by the next backup if it can't be reached.
        const b = await getKV('business');
        if (b) await setKV('business', { ...b, name: name.trim(), nameSynced: false });
        if (session) {
          try {
            await renameBusiness(session.token, name.trim());
            const latest = await getKV('business');
            if (latest) await setKV('business', { ...latest, nameSynced: true });
          } catch { /* retried by the next backup */ }
        }
        toast({ text: t('Saved') });
        onDone();
      }}>{t('Save')}</button>
    </>
  );
}

function ChangePassword({ onDone }: { onDone: () => void }) {
  const session = useSession();
  const toast = useToast();
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <p className="small" style={{ margin: 0 }}>{SMS_ENABLED ? t('Sign in with it next time, even without an SMS. At least 6 characters.') : t('Use at least 6 characters.')}</p>
      <div className="field">
        <label htmlFor="pw">{t('New password')}</label>
        <div className="field-box">
          <input id="pw" type={show ? 'text' : 'password'} autoComplete="new-password" value={pw} maxLength={72}
            onChange={(e) => setPw(e.target.value)} style={{ paddingLeft: 14 }} />
          <button type="button" className="show-btn" onClick={() => setShow(!show)}>{show ? t('Hide') : t('Show')}</button>
        </div>
      </div>
      {error && <p className="error" style={{ padding: 0 }}>{error}</p>}
      <button type="button" className="btn" disabled={pw.length < 6 || !session} onClick={async () => {
        if (!session) return;
        setError('');
        try {
          await setPassword(session.token, pw);
          toast({ text: t('Password saved') });
          onDone();
        } catch (e) {
          setError(e instanceof ApiError && e.offline ? t("Can't reach Ledjah. Check your internet and try again.") : t('Something went wrong. Try again.'));
        }
      }}>{t('Save password')}</button>
    </>
  );
}

/**
 * Signs out and removes the book from this phone (phones get shared and sold). The book comes back
 * when the agent signs in again, so it first tries to back up anything not yet on the server.
 */
function SignOut({ onCancel }: { onCancel: () => void }) {
  const session = useSession();
  const [left, setLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void syncNow().then(unsyncedCount).then(setLeft); }, []);
  return (
    <>
      <p className="small" style={{ margin: 0, lineHeight: 1.5 }}>
        {t('Your book will be removed from this phone. Sign in again with your phone number to bring it back.')}
      </p>
      {left !== null && left > 0 && (
        <p className="error" style={{ padding: 0 }}>
          {t("{n} changes haven't been backed up yet. Connect to the internet and wait a moment, or they will be lost.", { n: left })}
        </p>
      )}
      <button type="button" className="btn btn-danger" disabled={busy || left === null} onClick={async () => {
        setBusy(true);
        if (session) { try { await logout(session.token); } catch { /* the session expires on its own */ } }
        // Empty the book first (always works), then drop the database. Deleting can wait forever if
        // another tab still has it open, so don't let that block signing out.
        await db.transaction('rw', db.days, db.entries, db.kv, async () => {
          await Promise.all([db.days.clear(), db.entries.clear(), db.kv.clear()]);
        });
        await Promise.race([db.delete().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
        window.location.replace(window.location.pathname);
      }}>{left ? t('Sign out anyway') : t('Sign out')}</button>
      <button type="button" className="btn btn-secondary" onClick={onCancel}>{t('Cancel')}</button>
    </>
  );
}

/** The agent's POS list: add one (with its balance today) or remove one that was never used. */
function PosManager() {
  const business = useBusiness();
  const accounts = posAccounts(business);
  const toast = useToast();
  const used = useLiveQuery(async () => new Set((await db.entries.toArray()).map((e) => e.posId).filter(Boolean)), []);
  const [adding, setAdding] = useState(false);
  const [provider, setProvider] = useState<Provider>('moniepoint');
  const [name, setName] = useState('');
  const [balance, setBalance] = useState('');
  const PROVIDERS = Object.keys(PROVIDER_LABEL) as Provider[];
  const ok = provider !== 'other' || name.trim().length > 0;

  if (adding) {
    return (
      <>
        <div className="pos-pick" role="radiogroup" aria-label={t('Which POS?')} style={{ paddingTop: 0, flexWrap: 'wrap' }}>
          {PROVIDERS.map((p) => (
            <button key={p} type="button" role="radio" aria-checked={provider === p} className="pos-chip" onClick={() => setProvider(p)}>
              <span className="tile tile-letter" aria-hidden="true">{providerLabel(p)[0]}</span>{providerLabel(p)}
            </button>
          ))}
        </div>
        <div className="field">
          <label htmlFor="pos-name">{provider === 'other' ? t('Type the name') : t('Name (optional)')}</label>
          <input id="pos-name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)}
            placeholder={provider === 'other' ? t('Type the name') : `${providerLabel(provider)} 2`} />
        </div>
        <div className="field">
          <label htmlFor="pos-balance">{t('Balance on it now')}</label>
          <div className="field-box"><span className="prefix">₦</span>
            <input id="pos-balance" inputMode="numeric" value={balance} placeholder="0"
              onChange={(e) => setBalance(e.target.value.replace(/[^0-9]/g, '').replace(/\B(?=(\d{3})+(?!\d))/g, ','))} />
          </div>
        </div>
        <button type="button" className="btn" disabled={!ok} onClick={async () => {
          const id = newPosId(provider, accounts);
          await addPos({ id, provider, name: name.trim() || undefined }, naira(Number(balance.replace(/,/g, '') || 0)));
          toast({ text: t('POS added') });
          setAdding(false); setName(''); setBalance('');
        }}>{t('Add POS')}</button>
        <button type="button" className="btn btn-secondary" onClick={() => setAdding(false)}>{t('Cancel')}</button>
      </>
    );
  }

  return (
    <>
      <div className="card card-pad">
        {accounts.map((a) => (
          <div className="line" key={a.id}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="tile tile-letter" aria-hidden="true">{posName(a)[0]}</span>
              <span className="label ink">{posName(a)}</span>
            </span>
            {accounts.length > 1 && used && !used.has(a.id) && (
              <button type="button" className="link-btn" style={{ color: 'var(--red)' }} onClick={async () => {
                const done = await removePos(a.id);
                toast({ text: done ? t('POS removed') : t("This POS has entries, so it can't be removed.") });
              }}>{t('Remove')}</button>
            )}
          </div>
        ))}
      </div>
      <button type="button" className="btn btn-secondary" onClick={() => setAdding(true)}><Icon name="plus" stroke={2.2} />{t('Add a POS')}</button>
    </>
  );
}

/** Settings › Edit charges: saves to the phone and goes back. */
export function ChargeTable() {
  const saved = useRateCards();
  const [, navigate] = useLocation();
  const toast = useToast();
  if (!saved) return <main className="screen" />;
  return (
    <ChargeTableView
      initial={saved}
      back="/settings"
      onSave={async (cards) => { await saveRateCards(cards); toast({ text: t('Charges saved') }); navigate('/settings'); }}
    />
  );
}

/** The charge table editor. Withdrawals and transfers/deposits are kept separately. */
export function ChargeTableView(props: { initial: RateCard[]; back?: string; onBack?: () => void; onSave: (cards: RateCard[]) => void }) {
  const [cards, setCards] = useState<RateCard[]>(() => structuredClone(props.initial));
  const [kind, setKind] = useState<RateCardKind>('withdrawal');
  useEffect(() => setCards(structuredClone(props.initial)), [props.initial]);
  const card = cards.find((c) => c.kind === kind)!;

  const setCharge = (i: number, text: string) => {
    const digits = text.replace(/[^0-9]/g, '').slice(0, 7);
    setCards(cards.map((c) => c.kind !== kind ? c : {
      ...c, bands: c.bands.map((b, j) => (j === i ? { ...b, charge: naira(Number(digits || 0)) } : b)),
    }));
  };

  return (
    <main className="screen">
      <TopBar back={props.back} onBack={props.onBack} />
      <div className="intro" style={{ paddingTop: 16 }}><h1 className="title">{t('Edit charges')}</h1><p className="sub">{t('Above ₦100,000, you type the charge each time.')}</p></div>
      <div className="pad" style={{ paddingTop: 16, paddingBottom: 12 }}>
        <Segmented label={t('Transaction type')} value={kind} onChange={setKind}
          options={[['withdrawal', t('Withdrawal')], ['transfer', t('Transfer & deposit')]]} />
      </div>
      <div className="pad grow">
        <div className="card" style={{ padding: '2px 14px' }}>
          {card.bands.map((b, i) => (
            <div className="line" key={b.min} style={{ minHeight: 49, padding: 0 }}>
              <label htmlFor={`b${i}`} className="label">{formatNaira(b.min)} – {formatNaira(b.max).slice(1)}</label>
              <input id={`b${i}`} className="band-input" inputMode="numeric" value={formatNaira(b.charge)}
                onChange={(e) => setCharge(i, e.target.value)} />
            </div>
          ))}
        </div>
      </div>
      <div className="actions" style={{ paddingTop: 14 }}>
        <button type="button" className="btn" onClick={() => props.onSave(cards)}>{t('Save charges')}</button>
      </div>
    </main>
  );
}

/** The language list, shared by signup and Settings. */
export function LanguageList({ value, onChange, bare }: { value: Language; onChange: (l: Language) => void; bare?: boolean }) {
  return (
    <div role="radiogroup" aria-label={t('Language')} className={bare ? 'stack' : 'pad stack'} style={bare ? undefined : { paddingTop: 22 }}>
      {LANGUAGES.map((l) => (
        <Choice key={l.id} checked={value === l.id} onSelect={() => onChange(l.id)} title={l.name} desc={l.native} />
      ))}
    </div>
  );
}

/** Settings › Language: switches the whole app at once. */
export function LanguageSettings() {
  const language = useLiveQuery(async () => (await getKV('language')) ?? 'en', []);
  if (!language) return <main className="screen" />;
  return (
    <main className="screen">
      <TopBar back="/settings" />
      <div className="intro"><h1 className="title">{t('Choose your language')}</h1></div>
      <LanguageList value={language} onChange={(l) => void setKV('language', l)} />
    </main>
  );
}
