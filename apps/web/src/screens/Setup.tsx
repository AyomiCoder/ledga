import { useEffect, useRef, useState } from 'react';
import { DEFAULT_BANDS, defaultRateCards, formatNaira, type Kobo, type RateCard } from '@ledjah/ledger';
import { ApiError, SMS_ENABLED, createBusiness, getMe, loginWithPassword, register, requestCode, setPassword, verifyCode, type ApiBusiness } from '../api';
import { completeSetup } from '../book';
import { PROVIDER_LABEL, providerLabel } from '../copy';
import { t } from '../i18n';
import { setKV, type Language, type PosAccount, type Provider } from '../db';
import { posName } from '../pos';
import { billingFrom, restoreAll } from '../sync';
import { AmountDisplay, Brand, Choice, Icon, Logo, NumberPad, Progress, TopBar, useAmount } from '../ui';
import { ChargeTableView, LanguageList } from './Settings';

/**
 * First run, as on the canvas: Welcome → Language → Phone (1 of 6) → SMS code (2) → POS (3) → Charges (4)
 * → Starting cash (5) → Starting POS balance (6). "I already have an account" goes Phone → Code and
 * brings the book back from the server. While there is no SMS provider (SMS_ENABLED off), the code step is skipped:
 * sign-up is Phone → Create password, and sign-in is Phone → Password.
 */
type Step = 'welcome' | 'language' | 'phone' | 'code' | 'pwlogin' | 'password' | 'name' | 'provider' | 'charges' | 'chargeTable' | 'cash' | 'float';
const PREV: Partial<Record<Step, Step>> = {
  language: 'welcome', phone: 'language', code: 'phone', pwlogin: 'phone', password: SMS_ENABLED ? 'code' : 'phone', name: 'password', provider: 'name',
  charges: 'provider', chargeTable: 'charges', cash: 'charges', float: 'cash',
};
const STEP_NO: Partial<Record<Step, number>> = SMS_ENABLED
  ? { phone: 1, code: 2, password: 3, name: 4, provider: 5, charges: 6, cash: 7, float: 8 }
  : { phone: 1, password: 2, name: 3, provider: 4, charges: 5, cash: 6, float: 7 };
/** Steps before the POS balances, which come one per POS. */
const FIXED_STEPS = SMS_ENABLED ? 7 : 6;
const PROVIDERS = Object.keys(PROVIDER_LABEL) as Provider[];

const DEFAULT_NAME = 'My POS';

export function Setup() {
  const [step, setStep] = useState<Step>('welcome');
  const [login, setLogin] = useState(false);
  const [language, setLanguage] = useState<Language>('en');
  const [phone, setPhone] = useState(''); // as typed after +234
  const [token, setToken] = useState<{ token: string; userId: string; phone: string } | null>(null);
  const [existing, setExisting] = useState<ApiBusiness | null>(null);
  const [selected, setSelected] = useState<Provider[]>(['moniepoint']);
  const [providerOther, setProviderOther] = useState('');
  const [floatIdx, setFloatIdx] = useState(0); // which POS's balance we're asking for
  const [floats, setFloats] = useState<Record<string, Kobo>>({});
  const accounts: PosAccount[] = (existing && selected.length === 0 ? [existing.provider] : selected)
    .map((p) => ({ id: p, provider: p, name: p === 'other' ? providerOther.trim() || undefined : undefined }));
  const [cards, setCards] = useState<RateCard[]>(defaultRateCards);
  const [cash, setCash] = useState<Kobo>(0);
  const [businessName, setBusinessName] = useState('');
  const back = () => {
    if (step === 'phone' && login) { setStep('welcome'); return; }
    if (step === 'float' && floatIdx > 0) { setFloatIdx(floatIdx - 1); return; }
    setStep(PREV[step] ?? 'welcome');
  };
  const n = step === 'float' ? FIXED_STEPS + 1 + floatIdx : STEP_NO[step];
  const progress = n && !login ? <Progress step={n} of={FIXED_STEPS + Math.max(accounts.length, 1)} /> : null;

  /** After an SMS code or a password: bring back an existing book, or carry on setting up. */
  async function afterSignIn(v: { token: string; user: { id: string; phone: string }; business: ApiBusiness | null }) {
    const session = { token: v.token, userId: v.user.id, phone: v.user.phone };
    setToken(session);
    if (v.business) {
      // An account that already has a book: bring it back to this phone.
      await signIn(session, v.business);
      const { days } = await restoreAll(v.token);
      if (days === 0) { setExisting(v.business); setSelected([v.business.provider]); setStep('cash'); }
      // Otherwise the app now has a business and a page, and leaves setup on its own.
      return;
    }
    // With SMS, a new account makes its password next. Without, it already has one.
    setStep(SMS_ENABLED ? 'password' : 'name');
  }

  if (step === 'welcome') {
    return (
      <Welcome
        onStart={() => { setLogin(false); setStep('language'); }}
        onLogin={() => { setLogin(true); setStep('phone'); }}
      />
    );
  }

  if (step === 'language') {
    return (
      <main className="screen">
        <TopBar onBack={back} />
        <div className="intro"><h1 className="title">{t('Choose your language')}</h1><p className="sub">{t('You can change it any time in Settings.')}</p></div>
        {/* Saved straight away so every screen after this one is in the chosen language. */}
        <LanguageList value={language} onChange={(l) => { setLanguage(l); void setKV('language', l); }} />
        <div className="actions"><button type="button" className="btn" onClick={() => setStep('phone')}>{t('Continue')}</button></div>
      </main>
    );
  }

  if (step === 'phone') {
    return (
      <PhoneStep progress={progress} value={phone} onChange={setPhone} onBack={back}
        onSent={() => setStep(SMS_ENABLED ? 'code' : login ? 'pwlogin' : 'password')}
        onPassword={login && SMS_ENABLED ? () => setStep('pwlogin') : undefined} />
    );
  }

  if (step === 'pwlogin') {
    return <PasswordLoginStep phone={toE164(phone)} onBack={back} onCode={() => setStep('phone')} onSignedIn={afterSignIn} />;
  }

  if (step === 'password') {
    if (!SMS_ENABLED) {
      return <CreatePasswordStep progress={progress} phone={toE164(phone)} onBack={back} onRegistered={afterSignIn}
        onSignIn={() => { setLogin(true); setStep('pwlogin'); }} />;
    }
    return <CreatePasswordStep progress={progress} token={token?.token ?? ''} onDone={() => setStep('name')} />;
  }

  if (step === 'name') {
    return (
      <main className="screen">
        <TopBar onBack={back} />
        {progress}
        <div className="intro">
          <h1 className="title">{t("What's your business called?")}</h1>
          <p className="sub">{t("We'll put it on your book and your day book. You can change it later.")}</p>
        </div>
        <form className="pad field" style={{ paddingTop: 24 }} onSubmit={(e) => { e.preventDefault(); setStep('provider'); }}>
          <label htmlFor="biz">{t('Business name')}</label>
          <input id="biz" className="input" autoFocus value={businessName} maxLength={60} autoComplete="organization"
            placeholder={t('e.g. Chinedu POS')} onChange={(e) => setBusinessName(e.target.value)} />
        </form>
        <div className="actions">
          <button type="button" className="btn" disabled={!businessName.trim()} onClick={() => setStep('provider')}>{t('Continue')}</button>
          <button type="button" className="btn-text" onClick={() => { setBusinessName(''); setStep('provider'); }}>{t("I don't have one")}</button>
        </div>
      </main>
    );
  }

  if (step === 'code') {
    return (
      <CodeStep
        progress={progress}
        phone={toE164(phone)}
        onBack={back}
        onVerified={afterSignIn}
      />
    );
  }

  if (step === 'provider') {
    const hasOther = selected.includes('other');
    const ok = selected.length > 0 && (!hasOther || providerOther.trim().length > 0);
    const toggle = (p: Provider) => setSelected(selected.includes(p) ? selected.filter((x) => x !== p) : PROVIDERS.filter((x) => x === p || selected.includes(x)));
    return (
      <main className="screen">
        <TopBar onBack={back} />
        {progress}
        <div className="intro"><h1 className="title">{t('Which POS do you use?')}</h1><p className="sub">{t('Pick all the POS you use. Ledjah keeps each balance separate.')}</p></div>
        <div role="group" aria-label={t('Your POS')} className="pad stack" style={{ paddingTop: 22 }}>
          {PROVIDERS.map((p) => (
            <Choice key={p} multi checked={selected.includes(p)} onSelect={() => toggle(p)} title={providerLabel(p)}
              desc={p === 'other' && !hasOther ? t('Type the name') : undefined}
              lead={<span className="tile tile-letter">{providerLabel(p)[0]}</span>} />
          ))}
          {hasOther && (
            <input className="input" aria-label={t('Type the name')} autoFocus value={providerOther} maxLength={60}
              placeholder={t('Type the name')} onChange={(e) => setProviderOther(e.target.value)} />
          )}
        </div>
        <div className="actions"><button type="button" className="btn" disabled={!ok} onClick={() => { setFloatIdx(0); setStep('charges'); }}>{t('Continue')}</button></div>
      </main>
    );
  }

  if (step === 'charges') {
    const withdrawal = cards.find((c) => c.kind === 'withdrawal')?.bands ?? DEFAULT_BANDS;
    const top = withdrawal[withdrawal.length - 1];
    return (
      <main className="screen">
        <TopBar onBack={back} />
        {progress}
        <div className="intro">
          <h1 className="title">{t('Your withdrawal charges')}</h1>
          <p className="sub">{t("We've filled in what most agents charge. You can still charge any customer less on the day.")}</p>
        </div>
        <div className="pad" style={{ paddingTop: 22 }}>
          <div className="card card-pad">
            {withdrawal.slice(0, 4).map((b) => (
              <div className="line" key={b.min}>
                <span className="label">{formatNaira(b.min)} – {formatNaira(b.max).slice(1)}</span>
                <span className="value">{formatNaira(b.charge)}</span>
              </div>
            ))}
            <button type="button" className="see-all" onClick={() => setStep('chargeTable')}>
              {t('See all {n}, up to {amount}', { n: withdrawal.length, amount: formatNaira(top?.max ?? 0) })}<Icon name="chevron" size={16} stroke={2} />
            </button>
          </div>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => setStep('cash')}>{t('Use these charges')}</button>
          <button type="button" className="btn btn-secondary" onClick={() => setStep('chargeTable')}>{t('Edit charges')}</button>
        </div>
      </main>
    );
  }

  if (step === 'chargeTable') {
    return <ChargeTableView initial={cards} onBack={back} onSave={(c) => { setCards(c); setStep('charges'); }} />;
  }

  const current = accounts[floatIdx] ?? accounts[0]!;
  const providerName = posName(current);
  return (
    <OpeningStep
      key={step + floatIdx}
      initial={step === 'cash' ? cash : floats[current.id] ?? 0}
      progress={progress}
      title={step === 'cash' ? t('How much cash do you have now?')
        : accounts.length > 1 ? t("What's your {provider} balance now?", { provider: providerName }) : t("What's your POS balance now?")}
      sub={step === 'cash' ? t('Count the cash at your stand and type the total.') : t('Check the balance on your {provider} app and type it.', { provider: providerName })}
      onBack={back}
      onDone={async (amount) => {
        if (step === 'cash') { setCash(amount); setFloatIdx(0); setStep('float'); return; }
        const all = { ...floats, [current.id]: amount };
        setFloats(all);
        if (floatIdx < accounts.length - 1) { setFloatIdx(floatIdx + 1); return; }
        if (!token) throw new ApiError(401, 'no_session', t('Sign in again.'));
        // A returning account with no pages yet already has its business; a new one creates it now.
        const first = accounts[0]!;
        const b = existing ?? (await newBusiness(token.token, { name: businessName.trim() || DEFAULT_NAME, provider: first.provider, providerOther: first.name ?? '', language }));
        await setKV('language', language);
        await setKV('session', token);
        await completeSetup({
          business: { id: b.id, name: b.name, provider: b.provider, providerOther: b.provider_other ?? undefined, pos: accounts },
          cards,
          openingCash: cash,
          openingFloats: all,
        });
      }}
    />
  );
}

/* ---------- Steps ---------- */

function BookCard() {
  return (
    <div className="card book-card" aria-hidden="true" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="row-between"><span className="small">{t('Charges today')}</span><span className="badge badge-lemon">{t('Book balanced')}</span></div>
      <span style={{ fontSize: 32, fontWeight: 600, letterSpacing: '-0.03em' }}>₦7,850</span>
      <div className="small" style={{ display: 'flex', gap: 20, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
        <span>{t('Cash')} <b className="ink-600">₦96,400</b></span><span>POS <b className="ink-600">₦142,180</b></span>
      </div>
    </div>
  );
}

/**
 * On a computer, every signup step sits on the right with a brand panel on the left.
 * On a phone the panel is hidden and each step fills the screen, as on the canvas.
 */
export function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth-side desk-only" aria-hidden="true">
        <div className="brand"><span className="logo-ring"><Logo size={34} /></span><span className="wordmark" style={{ color: '#fff' }}>ledjah</span></div>
        <div className="auth-hero">
          <h2>{t('Your POS book,')}<br /><span>{t('always balanced.')}</span></h2>
          <p>{t('Write each transaction in seconds. Know your profit and catch missing money every evening.')}</p>
          <div className="auth-cards">
            <BookCard />
            <div className="card auth-float">
              <span className="mark" style={{ width: 36, height: 36, borderRadius: 10 }}><Icon name="check" size={18} stroke={2.4} /></span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>{t('Page {n} is balanced', { n: 213 })}</span>
                <span className="small">{t('Profit today')} ₦6,350</span>
              </span>
            </div>
          </div>
        </div>
        <span className="auth-foot">Moniepoint · OPay · Palmpay</span>
      </aside>
      <div className="auth-main">{children}</div>
    </div>
  );
}

function Welcome({ onStart, onLogin }: { onStart: () => void; onLogin: () => void }) {
  return (
    <main className="screen welcome">
      <div className="phone-only" style={{ padding: '20px 20px 0' }}><Brand /></div>
      <div className="pad grow" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 28 }}>
        <div className="stack phone-only" style={{ gap: 12 }}>
          <h1 className="hero-title">{t('Your POS book,')}<br />{t('always balanced.')}</h1>
          <p className="sub" style={{ fontSize: 16, lineHeight: 1.55 }}>{t('Write each transaction in seconds. Know your profit and catch missing money every evening.')}</p>
        </div>
        <div className="stack desk-only" style={{ gap: 8 }}>
          <h1 className="title-xl">{t('Set up your book')}</h1>
          <p className="sub">{t('It takes two minutes with your phone number. Free for 14 days.')}</p>
        </div>
        <div className="phone-only"><BookCard /></div>
      </div>
      <div className="actions" style={{ paddingTop: 0 }}>
        <button type="button" className="btn" onClick={onStart}>{t('Get started')}</button>
        <button type="button" className="btn btn-secondary" onClick={onLogin}>{t('I already have an account')}</button>
      </div>
    </main>
  );
}

function PhoneStep(props: {
  progress: React.ReactNode; value: string; onChange: (v: string) => void; onBack: () => void; onSent: () => void;
  /** Signing in: offer a password instead of an SMS code. */
  onPassword?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = isNigerianMobile(props.value);
  async function send() {
    if (!valid || busy) return;
    if (!SMS_ENABLED) { props.onSent(); return; }
    setBusy(true); setError('');
    try {
      await requestCode(toE164(props.value));
      props.onSent();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="screen">
      <TopBar onBack={props.onBack} />
      {props.progress}
      <div className="intro"><h1 className="title">{t("What's your phone number?")}</h1><p className="sub">{SMS_ENABLED ? t("We'll text you a code to confirm it's you.") : t('You sign in with your phone number and a password.')}</p></div>
      <form className="pad field" style={{ paddingTop: 24 }} onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label htmlFor="phone">{t('Phone number')}</label>
        <div className="field-box">
          <span className="prefix">+234</span>
          <input id="phone" inputMode="tel" autoComplete="tel-national" autoFocus value={props.value} placeholder="803 123 4567"
            onChange={(e) => props.onChange(formatLocal(e.target.value))} />
        </div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={!valid || busy} onClick={send}>{busy ? t('Sending…') : SMS_ENABLED ? t('Send code by SMS') : t('Continue')}</button>
        {props.onPassword && (
          <button type="button" className="btn btn-secondary" disabled={!valid} onClick={props.onPassword}>{t('Sign in with password')}</button>
        )}
      </div>
    </main>
  );
}

function PasswordField(props: { id: string; value: string; onChange: (v: string) => void; autoComplete: string; label: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="pad field" style={{ paddingTop: 24 }}>
      <label htmlFor={props.id}>{props.label}</label>
      <div className="field-box">
        <input id={props.id} type={show ? 'text' : 'password'} autoComplete={props.autoComplete} autoFocus value={props.value}
          maxLength={72} onChange={(e) => props.onChange(e.target.value)} style={{ paddingLeft: 14 }} />
        <button type="button" className="show-btn" onClick={() => setShow(!show)}>{show ? t('Hide') : t('Show')}</button>
      </div>
    </div>
  );
}

function PasswordLoginStep(props: {
  phone: string; onBack: () => void; onCode: () => void;
  onSignedIn: (v: Awaited<ReturnType<typeof loginWithPassword>>) => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go() {
    if (password.length < 6 || busy) return;
    setBusy(true); setError('');
    try { await props.onSignedIn(await loginWithPassword(props.phone, password)); } catch (e) { setError(errorText(e)); setBusy(false); }
  }
  return (
    <main className="screen">
      <TopBar onBack={props.onBack} />
      <div className="intro">
        <h1 className="title">{t('Enter your password')}</h1>
        <p className="sub">{t('For {phone}.', { phone: props.phone.replace(/^\+234(\d{3})(\d{3})(\d{4})$/, '+234 $1 $2 $3') })}</p>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <PasswordField id="password" label={t('Password')} value={password} onChange={setPassword} autoComplete="current-password" />
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={password.length < 6 || busy} onClick={go}>{busy ? t('Checking…') : t('Sign in')}</button>
        {SMS_ENABLED && <button type="button" className="btn-text" onClick={props.onCode}>{t('Use an SMS code instead')}</button>}
      </div>
    </main>
  );
}

type SignedIn = Awaited<ReturnType<typeof register>>;

/**
 * With SMS: the account exists already (from the code) and this adds a password, which can be skipped.
 * Without SMS: this creates the account itself from the phone number and password.
 */
function CreatePasswordStep(props: { progress: React.ReactNode } & (
  | { token: string; onDone: () => void }
  | { phone: string; onBack: () => void; onRegistered: (v: SignedIn) => Promise<void>; onSignIn: () => void }
)) {
  const [password, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [taken, setTaken] = useState(false);
  const signup = 'phone' in props;
  async function save() {
    if (password.length < 6 || busy) return;
    setBusy(true); setError(''); setTaken(false);
    try {
      if ('phone' in props) await props.onRegistered(await register(props.phone, password));
      else { await setPassword(props.token, password); props.onDone(); }
    } catch (e) {
      setTaken(e instanceof ApiError && e.code === 'phone_taken');
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <main className="screen">
      {'phone' in props ? <TopBar onBack={props.onBack} /> : <div className="topbar" />}
      {props.progress}
      <div className="intro">
        <h1 className="title">{t('Create a password')}</h1>
        <p className="sub">{signup ? t("You'll sign in with it and your phone number. At least 6 characters.")
          : t('Sign in with it next time, even without an SMS. At least 6 characters.')}</p>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <PasswordField id="new-password" label={t('Password')} value={password} onChange={setPw} autoComplete="new-password" />
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={password.length < 6 || busy} onClick={save}>{busy ? (signup ? t('Creating…') : t('Saving…')) : signup ? t('Create account') : t('Save password')}</button>
        {'phone' in props
          ? taken && <button type="button" className="btn btn-secondary" onClick={props.onSignIn}>{t('Sign in instead')}</button>
          : <button type="button" className="btn-text" onClick={props.onDone}>{t('Skip for now')}</button>}
      </div>
    </main>
  );
}

function CodeStep(props: {
  progress: React.ReactNode; phone: string; onBack: () => void;
  onVerified: (v: Awaited<ReturnType<typeof verifyCode>>) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wait, setWait] = useState(60);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait(wait - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);

  async function confirm(c = code) {
    if (c.length !== 6 || busy) return;
    setBusy(true); setError('');
    try {
      await props.onVerified(await verifyCode(props.phone, c));
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  async function resend() {
    setError('');
    try { const r = await requestCode(props.phone); setWait(r.resend_after_seconds); } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <main className="screen">
      <TopBar onBack={props.onBack} />
      {props.progress}
      <div className="intro"><h1 className="title">{t('Enter the 6-digit code')}</h1><p className="sub">{t('We sent it by SMS to {phone}.', { phone: props.phone.replace(/^\+234(\d{3})(\d{3})(\d{4})$/, '+234 $1 $2 $3') })}</p></div>
      <div className="otp" onClick={() => input.current?.focus()}>
        <div className="otp-boxes" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className={i === Math.min(code.length, 5) ? 'active' : undefined}>{code[i] ?? ''}</span>
          ))}
        </div>
        <input ref={input} aria-label={t('6-digit code')} inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code}
          onChange={(e) => {
            const c = e.target.value.replace(/[^0-9]/g, '').slice(0, 6);
            setCode(c);
            if (c.length === 6) void confirm(c);
          }} />
      </div>
      <div className="pad row-between" style={{ paddingTop: 16, fontSize: 14 }}>
        <span className="c-muted">{t("Didn't get it?")}</span>
        <button type="button" className="resend" disabled={wait > 0} onClick={resend}>
          {wait > 0 ? t('Resend in {time}', { time: `${Math.floor(wait / 60)}:${String(wait % 60).padStart(2, '0')}` }) : t('Resend code')}
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={code.length !== 6 || busy} onClick={() => confirm()}>{busy ? t('Checking…') : t('Confirm')}</button>
      </div>
    </main>
  );
}

function OpeningStep(props: { progress: React.ReactNode; title: string; sub: string; initial?: Kobo; onBack: () => void; onDone: (k: Kobo) => Promise<void> }) {
  const amount = useAmount(props.initial ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <main className="screen">
      <TopBar onBack={props.onBack} />
      {props.progress}
      <div className="intro"><h1 className="title">{props.title}</h1><p className="sub">{props.sub}</p></div>
      <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 96 }}><AmountDisplay kobo={amount.kobo} /></div>
      <NumberPad onPress={amount.press} />
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={async () => {
          setBusy(true); setError('');
          try { await props.onDone(amount.kobo); } catch (e) {
            setError(errorText(e));
          } finally { setBusy(false); }
        }}>{t('Continue')}</button>
      </div>
    </main>
  );
}

/* ---------- Helpers ---------- */

async function newBusiness(token: string, b: { name: string; provider: Provider; providerOther: string; language: Language }): Promise<ApiBusiness> {
  try {
    const me = await createBusiness(token, {
      name: b.name, provider: b.provider, language: b.language,
      ...(b.provider === 'other' ? { provider_other: b.providerOther.trim() } : {}),
    });
    if (me.days) await setKV('billing', billingFrom(me.days));
    return me.business!;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'business_exists') {
      const me = await getMe(token);
      if (me.days) await setKV('billing', billingFrom(me.days));
      return me.business!;
    }
    throw e;
  }
}

/** Saves the session and business for an account that already exists. */
async function signIn(session: { token: string; userId: string; phone: string }, b: ApiBusiness) {
  await setKV('session', session);
  await setKV('language', b.language);
  const me = await getMe(session.token);
  if (me.days) await setKV('billing', billingFrom(me.days));
  await setKV('business', { id: b.id, name: b.name, provider: b.provider, providerOther: b.provider_other ?? undefined });
}

/** "803 123 4567" as the agent types; a leading 0 is dropped since +234 is shown. */
function formatLocal(raw: string): string {
  let d = raw.replace(/[^0-9]/g, '');
  if (d.startsWith('234')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  d = d.slice(0, 10);
  return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join(' ');
}

function isNigerianMobile(local: string): boolean {
  return /^[789][01]\d{8}$/.test(local.replace(/\s/g, ''));
}

function toE164(local: string): string {
  return '+234' + local.replace(/\s/g, '');
}

/** API errors in the agent's language. */
function errorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : '';
  switch (code) {
    case 'offline': return t("Can't reach Ledjah. Check your internet and try again.");
    case 'invalid_phone': return t('Enter a valid Nigerian mobile number.');
    case 'too_many_requests': return t('Too many codes asked for. Try again in an hour.');
    case 'sms_failed': return t("We couldn't send the code. Try again.");
    case 'invalid_code': return t('That code is wrong or has expired.');
    case 'invalid_password': return t('Wrong phone number or password.');
    case 'too_many_logins': return SMS_ENABLED ? t('Too many wrong passwords. Wait 15 minutes or use an SMS code.') : t('Too many wrong passwords. Wait 15 minutes and try again.');
    case 'phone_taken': return t('This number already has an account. Sign in instead.');
    case 'weak_password': return t('Use at least 6 characters.');
    default: return t('Something went wrong. Try again.');
  }
}
