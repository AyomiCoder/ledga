import { useEffect, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { motionOn, naira, useCountUp, useInView, useRevealOnScroll } from './motion';

const APP_URL = import.meta.env.VITE_APP_URL || 'http://localhost:5180/';

/* ---------- Icons (paths copied from the design) ---------- */

function Logo({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Ledjah logo">
      <rect width="64" height="64" rx="17" fill="#0F1A14" />
      <path d="M22 16v29l22-17" fill="none" stroke="#E2F36B" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="44" cy="45" r="4.5" fill="#FFFFFF" />
    </svg>
  );
}

function Icon({ size, stroke = 1.8, children }: { size: number; stroke?: number; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const Arrow = () => (
  <Icon size={16} stroke={2.2}>
    <path className="arrow-path" d="M5 12h14M13 6l6 6-6 6" />
  </Icon>
);
const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
const CLOCK = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>
);

/** Inline style helper for the stagger index read by useRevealOnScroll / CSS. */
const idx = (i: number) => ({ 'data-reveal': '', 'data-i': i });
const delay = (ms: number) => ({ '--d': `${ms}ms` }) as CSSProperties;

/* ---------- Header ---------- */

function Header() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <header className="header">
      <div className="wrap header-row">
        <a href="#top" className="brand" onClick={close}>
          <Logo size={30} />
          <span className="wordmark">ledjah</span>
        </a>
        <nav aria-label="Main" className={`nav${open ? ' is-open' : ''}`} id="main-nav">
          <a href="#how" onClick={close}>How it works</a>
          <a href="#pricing" onClick={close}>Pricing</a>
          <a href="#faq" onClick={close}>Questions</a>
        </nav>
        <div className="header-actions">
          <button
            type="button"
            className="btn btn-sm btn-light menu-btn"
            aria-expanded={open}
            aria-controls="main-nav"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((o) => !o)}
          >
            <Icon size={18} stroke={2}>
              <path className="menu-top" d="M4 8h16" />
              <path className="menu-bot" d="M4 16h16" />
            </Icon>
          </button>
          <a href={APP_URL} className="btn btn-sm btn-light">Log in</a>
          <a href={APP_URL} className="btn btn-sm btn-dark">Start free</a>
        </div>
      </div>
    </header>
  );
}

/* ---------- Hero ---------- */

type Entry = { label: string; time: string; amount: string; note: string; tone: 'green' | 'amber' | 'grey'; icon: ReactNode; order: number };

// `order` is when each row "gets written", oldest first, so the list fills the way a real day would.
const ENTRIES: Entry[] = [
  { label: 'Customer sent money', time: '4:52 pm', amount: '₦30,000', note: '+₦300', tone: 'green', icon: <path d="M7 17L17 7M9 7h8v8" />, order: 3 },
  {
    label: 'Customer collected cash',
    time: '4:40 pm',
    amount: '₦5,000',
    note: '+₦100',
    tone: 'green',
    icon: (
      <>
        <rect x="3" y="6" width="18" height="12" rx="2.5" />
        <circle cx="12" cy="12" r="2.5" />
      </>
    ),
    order: 2,
  },
  { label: 'Bayo collected cash', time: '11:00 am', amount: '₦20,000', note: 'Pending', tone: 'amber', icon: CLOCK, order: 0 },
  {
    label: 'Food',
    time: '1:00 pm',
    amount: '−₦1,500',
    note: 'Expense',
    tone: 'grey',
    icon: (
      <>
        <path d="M6 7h12l-1 13H7z" />
        <path d="M9 7a3 3 0 0 1 6 0" />
      </>
    ),
    order: 1,
  },
];

const ROW_START = 1100; // ms after load the first row is logged
const ROW_GAP = 420;

function PhoneMockup() {
  const charges = useCountUp(7850, true, 1800, ROW_START);
  return (
    <div className="mock" aria-hidden="true">
      <div className="phone">
        <div className="phone-top">
          <span className="phone-brand">
            <Logo size={24} />
            <span className="col">
              <span className="t12 w600">Mon, 23 Nov</span>
              <span className="t10 muted">Page 214</span>
            </span>
          </span>
          <span className="days-left">23 coins left</span>
        </div>
        <div className="phone-pad" style={{ paddingTop: 14 }}>
          <div className="card phone-summary">
            <span className="t11 muted">Charges today</span>
            <div className="charges">{naira(charges)}</div>
            <div className="split">
              <span className="col">
                <span className="t10 muted">Cash</span>
                <span className="t13 w600">₦96,400</span>
              </span>
              <span className="col split-right">
                <span className="t10 muted">POS balance</span>
                <span className="t13 w600">₦142,180</span>
              </span>
            </div>
          </div>
        </div>
        <div className="entries-title">Entries</div>
        <div className="phone-pad">
          <div className="card entries">
            {ENTRIES.map((e) => (
              <div key={e.label} className="entry" style={delay(ROW_START + e.order * ROW_GAP)}>
                <span className={`entry-icon tone-${e.tone}`}>
                  <Icon size={15}>{e.icon}</Icon>
                </span>
                <span className="entry-main">
                  <span className="t13 w500">{e.label}</span>
                  <span className="t11 faint">{e.time}</span>
                </span>
                <span className="entry-amt">
                  <span className="t13 w600">{e.amount}</span>
                  <span className={`t11 w500 note-${e.tone}`}>{e.note}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="phone-cta-wrap">
          <div className="phone-cta">+ New entry</div>
        </div>
      </div>

      <div className="float float-left">
        <div className="float-pop" style={delay(2900)}>
          <div className="float-bob">
            <div className="card float-card">
              <div className="row gap10">
                <span className="check-chip">
                  <Icon size={17} stroke={2.4}>
                    <path d={CHECK} />
                  </Icon>
                </span>
                <span className="col">
                  <span className="t13 w600">Page 213 balanced</span>
                  <span className="t11 muted">Profit ₦6,350</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="float float-right">
        <div className="float-pop" style={delay(3300)}>
          <div className="float-bob float-bob-late">
            <div className="card float-card col gap4">
              <span className="t11 muted">Missing money found</span>
              <div className="row between">
                <span className="t18 w600">₦5,000</span>
                <span className="pill pill-green">Fixed</span>
              </div>
              <span className="t11 muted">A withdrawal you forgot to write</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <section id="top" className="hero">
      <div className="wrap hero-row">
        <div className="hero-copy">
          <span className="badge enter" style={delay(80)}>
            <span className="badge-new">New</span>The book for Nigerian POS agents
          </span>
          <h1 className="h1 enter" style={delay(180)}>Know where every naira went.</h1>
          <p className="hero-lead enter" style={delay(300)}>
            Ledjah replaces the notebook at your POS stand. Write each transaction in seconds, close your day in a minute, and catch missing money before it becomes a loss.
          </p>
          <div className="btn-row hero-btns enter" style={delay(420)}>
            <a href={APP_URL} className="btn btn-lg btn-dark btn-arrow">
              Start free for 14 days
              <Arrow />
            </a>
            <a href="#how" className="btn btn-lg btn-light">See how it works</a>
          </div>
          <span className="t14 muted enter" style={delay(540)}>Then ₦50 a coin: one coin for each day you work. Works in your phone's browser. No download.</span>
        </div>
        <div className="hero-art enter-phone">
          <PhoneMockup />
        </div>
      </div>
    </section>
  );
}

/* ---------- Providers ---------- */

const PROVIDERS = ['Moniepoint', 'OPay', 'Palmpay', 'Any bank POS'];

function Providers() {
  return (
    <section aria-label="Works with" className="providers">
      <div className="wrap providers-row">
        <span className="t14 muted" data-reveal="">Use it alongside the POS you already have</span>
        <div className="marquee" data-reveal="" data-i="1">
          <div className="marquee-track">
            <div className="provider-list">
              {PROVIDERS.map((p) => (
                <span key={p}>{p}</span>
              ))}
            </div>
            {/* Second copy only shows on phones, where the strip scrolls as a loop. */}
            <div className="provider-list provider-dupe" aria-hidden="true">
              {PROVIDERS.map((p) => (
                <span key={p}>{p}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------- Section heading ---------- */

function Heading({ eyebrow, title, lead, gap = 16 }: { eyebrow: string; title: ReactNode; lead?: string; gap?: number }) {
  return (
    <div className="heading" style={{ gap }}>
      <span className="eyebrow" {...idx(0)}>{eyebrow}</span>
      <h2 className="h2" {...idx(1)}>{title}</h2>
      {lead && <p className="lead" style={{ maxWidth: 620 }} {...idx(2)}>{lead}</p>}
    </div>
  );
}

/* ---------- Features ---------- */

const FEATURES: { title: string; body: string; icon: ReactNode }[] = [
  {
    title: 'Write it in 5 seconds',
    body: 'Tap what happened, type the amount. Your charge fills in on its own.',
    icon: (
      <>
        <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" />
        <path d="M9 9h6M9 13h4" />
      </>
    ),
  },
  { title: 'Close in a minute', body: 'Type your cash and POS balance. Ledjah tells you if your book balances.', icon: <path d={CHECK} /> },
  { title: 'Never lose a pending', body: "Money didn't come in? Save it as pending and follow up until it's settled.", icon: CLOCK },
  {
    title: 'Your charges, your way',
    body: 'Set your own charges, then go easy on a regular customer any time.',
    icon: (
      <>
        <path d="M3 12V4h8l10 10-8 8z" />
        <circle cx="7.5" cy="8.5" r="1.5" />
      </>
    ),
  },
];

function Features() {
  return (
    <section aria-label="Features" className="section">
      <div className="wrap stack" style={{ gap: 48 }}>
        <Heading eyebrow="Why agents switch" title="Your notebook can't tell you where the ₦5,000 went. Ledjah can." />
        <div className="grid-4">
          {FEATURES.map((f, i) => (
            <div key={f.title} className="card lift feature" {...idx(i)}>
              <span className="feature-icon">
                <Icon size={20}>{f.icon}</Icon>
              </span>
              <h3 className="h3">{f.title}</h3>
              <p className="body">{f.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ---------- How it works ---------- */

const STEPS = [
  { n: '01', title: "Open today's page", body: 'Your cash and POS balance carry over from last night. Confirm and start.' },
  { n: '02', title: 'Write as you go', body: 'Withdrawals, transfers, bills, expenses. Each one takes a few taps.' },
  { n: '03', title: 'Close and sign off', body: 'Count your cash, check your POS. Ledjah shows your profit and any gap.' },
];

function How() {
  return (
    <section id="how" aria-label="How it works" className="section section-white">
      <div className="wrap stack" style={{ gap: 56 }}>
        <Heading eyebrow="How it works" title="One page for every day at your stand." />
        <div className="grid-3 steps">
          {STEPS.map((s, i) => (
            <div key={s.n} className="step" {...idx(i)}>
              <span className="step-n">{s.n}</span>
              <h3 className="h3 h3-20">{s.title}</h3>
              <p className="body">{s.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ---------- Closing time ---------- */

const REASONS = ['I forgot to write an entry', 'A transaction is pending', 'POS fees', 'I took it out', "I don't know"];
type Phase = 'idle' | 'likely' | 'picked';

/** Loops: blank question, then "Likely" appears on the first reason, then it gets picked. */
function useClosingLoop(): [RefObject<HTMLDivElement>, Phase] {
  const [ref, inView] = useInView<HTMLDivElement>(false, 0.45);
  const [phase, setPhase] = useState<Phase>('picked');
  useEffect(() => {
    if (!inView || !motionOn()) return;
    const timers: number[] = [];
    const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
    const cycle = () => {
      setPhase('idle');
      at(900, () => setPhase('likely'));
      at(1900, () => setPhase('picked'));
      at(6200, cycle);
    };
    cycle();
    return () => timers.forEach(clearTimeout);
  }, [inView]);
  return [ref, phase];
}

function Closing() {
  const [ref, phase] = useClosingLoop();
  return (
    <section aria-label="Account for every naira" className="section">
      <div className="wrap closing-row">
        <div className="closing-copy">
          <span className="eyebrow" {...idx(0)}>Closing time</span>
          <h2 className="h2" {...idx(1)}>If anything is short, you'll know why.</h2>
          <p className="lead" style={{ maxWidth: 520 }} {...idx(2)}>
            When your cash or POS doesn't match, Ledjah asks what happened and points to the likely reason. Every gap gets a reason, so tomorrow starts clean.
          </p>
          <ul className="ticks">
            {['Find withdrawals you forgot to write', 'Separate POS fees from missing money', 'See your real profit every evening'].map((t, i) => (
              <li key={t} {...idx(3 + i)}>
                <span className="tick">
                  <Icon size={18} stroke={2.2}>
                    <path d={CHECK} pathLength={1} />
                  </Icon>
                </span>
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div className="closing-art" {...idx(1)}>
          <div ref={ref} className={`card shadow-lg short-card phase-${phase}`} aria-hidden="true">
            <div className="short-head">
              <span className="col gap2">
                <span className="t13 muted">Cash</span>
                <span className="t20 w600">₦4,900 short</span>
              </span>
              <span className="pill pill-red">Short</span>
            </div>
            <span className="short-q">What happened to the ₦4,900?</span>
            {REASONS.map((r, i) => (
              <div key={r} className={`opt${i === 0 ? ' opt-first' : ''}`}>
                {i === 0 && <span className="opt-sel" />}
                <span className="opt-label">
                  {r}
                  {i === 0 && <span className="likely">Likely</span>}
                </span>
                <span className="radio">
                  {i === 0 && (
                    <span className="radio-on">
                      <span className="radio-dot" />
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------- Pricing ---------- */

function Price({ value }: { value: number }) {
  const [ref, inView] = useInView<HTMLSpanElement>(true, 0.6);
  const shown = useCountUp(value, inView, 1100);
  return (
    <span ref={ref} className="price">
      <span className="sr-only">{naira(value)}</span>
      <span aria-hidden="true">{naira(shown)}</span>
    </span>
  );
}

function Pricing() {
  return (
    <section id="pricing" aria-label="Pricing" className="section section-white">
      <div className="wrap stack" style={{ gap: 48 }}>
        <Heading
          eyebrow="Pricing"
          title="1 coin a day. Only on days you work."
          lead="Start with 14 days free. Then buy coins by bank transfer, at ₦50 a coin. A coin is only used on a day you write entries, and coins never expire."
        />
        <div className="grid-3 plans">
          <div className="card lift plan" {...idx(0)}>
            <span className="t15 w600">7 coins</span>
            <Price value={350} />
            <span className="t14 muted">₦50 a coin</span>
            <span className="t14 muted">A small start</span>
            <div style={{ marginTop: 8 }}>
              <a href={APP_URL} className="btn btn-lg btn-light">Start free</a>
            </div>
          </div>
          <div className="plan plan-dark lift" {...idx(1)}>
            <div className="row between">
              <span className="t15 w600">30 coins</span>
              <span className="pill pill-lemon">Most popular</span>
            </div>
            <Price value={1500} />
            <span className="t14 soft">₦50 a coin</span>
            <span className="t14 soft">Most agents pick this</span>
            <div style={{ marginTop: 8 }}>
              <a href={APP_URL} className="btn btn-lg btn-lemon">Start free</a>
            </div>
          </div>
          <div className="card lift plan" {...idx(2)}>
            <span className="t15 w600">90 coins</span>
            <Price value={4200} />
            <span className="t14 muted">About ₦47 a coin</span>
            <span className="t14 muted">Save ₦300</span>
            <div style={{ marginTop: 8 }}>
              <a href={APP_URL} className="btn btn-lg btn-light">Start free</a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------- FAQ ---------- */

const FAQS = [
  { q: 'Does Ledjah hold or move my money?', a: 'No. Ledjah is only your book. Your money stays in your cash box and on your POS. You buy coins by transfer, and those coins can only be used in Ledjah.' },
  { q: 'Do I need data all day?', a: 'No. Ledjah keeps working without data and saves everything when your connection comes back.' },
  { q: 'Which POS does it work with?', a: "Any of them. You use Ledjah next to your Moniepoint, OPay, Palmpay or bank POS. It doesn't connect to your terminal." },
  { q: 'Do I have to download an app?', a: "No. Open Ledjah in your phone's browser and add it to your home screen. It works like an app." },
  { q: 'What happens when my coins run out?', a: 'Your book stays safe. You can still see every page and close the day. Buy more coins to keep writing entries.' },
];

function Faq() {
  return (
    <section id="faq" aria-label="Questions" className="section">
      <div className="wrap faq-row">
        <div className="faq-head">
          <span className="eyebrow" {...idx(0)}>Questions</span>
          <h2 className="h2" {...idx(1)}>Good to know</h2>
        </div>
        <div className="faq-list">
          {FAQS.map((f, i) => (
            <details key={f.q} open={i === 0} {...idx(i)}>
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ---------- Final CTA ---------- */

function Cta() {
  return (
    <section aria-label="Get started" className="cta-section">
      <div className="wrap">
        <div className="cta" data-reveal="">
          <div className="cta-copy">
            <h2 className="h2 cta-title">
              Close tonight with a{' '}
              <span className="hl">
                <span className="hl-word">balanced</span> <span className="hl-word hl-word-2">book</span>
              </span>
              .
            </h2>
            <p className="cta-lead">Set up in two minutes with your phone number. Free for 14 days.</p>
          </div>
          <div className="btn-row">
            <a href={APP_URL} className="btn btn-lg btn-lemon btn-arrow">
              Start free
              <Arrow />
            </a>
            <a href="#how" className="btn btn-lg btn-ghost">How it works</a>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------- Footer ---------- */

function Footer() {
  return (
    <footer className="footer">
      <div className="wrap footer-row">
        <span className="footer-brand">
          <Logo size={26} />
          <span className="wordmark wordmark-sm">ledjah</span>
          <span className="tagline">Your POS book, always balanced.</span>
        </span>
        <nav aria-label="Footer" className="footer-nav">
          <a href="#privacy">Privacy</a>
          <a href="#terms">Terms</a>
          <a href="#contact">Contact</a>
        </nav>
      </div>
    </footer>
  );
}

export function App() {
  useRevealOnScroll();
  return (
    <div className="page">
      <Header />
      <main>
        <Hero />
        <Providers />
        <Features />
        <How />
        <Closing />
        <Pricing />
        <Faq />
        <Cta />
      </main>
      <Footer />
    </div>
  );
}
