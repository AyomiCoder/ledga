import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { formatNaira, parseNairaDigits, type EntryType, type Kobo } from '@ledjah/ledger';
import { Link } from 'wouter';
import { Drawer as Vaul } from 'vaul';
import { t } from './i18n';

/* ---------- Icons (paths from the Ledjah canvas) ---------- */

const ICONS = {
  back: <path d="M15 6l-6 6 6 6" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  cash: (<><rect x="3" y="6" width="18" height="12" rx="2.5" /><circle cx="12" cy="12" r="2.5" /></>),
  sent: <path d="M7 17L17 7M9 7h8v8" />,
  deposit: <path d="M17 7L7 17M15 17H7V9" />,
  bolt: <path d="M13 3L5 14h6l-1 7 8-11h-6z" />,
  move: <path d="M7 7h13l-4-4M17 17H4l4 4" />,
  bag: (<><path d="M6 7h12l-1 13H7z" /><path d="M9 7a3 3 0 0 1 6 0" /></>),
  clock: (<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  book: (<><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M9 9h6M9 13h4" /></>),
  gear: (<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>),
  del: (<><path d="M21 5H8l-6 7 6 7h13z" /><path d="M16 9l-5 6M11 9l5 6" /></>),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  phone: <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" />,
  note: (<><path d="M12 9v4M12 17h.01" /><circle cx="12" cy="12" r="9" /></>),
  info: (<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>),
  card: (<><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="M3 10h18M7 15h3" /></>),
  lock: (<><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  history: (<><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" /><path d="M3.5 3.5v5h5" /><path d="M12 8v4.5l3 2" /></>),
  share: (<><path d="M12 3v12" /><path d="M7.5 7.5L12 3l4.5 4.5" /><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></>),
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18, stroke = 1.8 }: { name: IconName; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

export const TYPE_ICON: Record<EntryType, IconName> = {
  withdrawal: 'cash', transfer: 'sent', deposit: 'deposit', bill: 'bolt',
  move_to_float: 'move', move_to_cash: 'move', expense: 'bag', adjustment: 'note', reversal: 'note',
};

/** The mark stays exactly as designed: an L that turns into a tick, and the coin. */
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Ledjah logo">
      <rect width="64" height="64" rx="17" fill="#0F1A14" />
      <path d="M22 16v29l22-17" fill="none" stroke="#E2F36B" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="44" cy="45" r="4.5" fill="#FFFFFF" />
    </svg>
  );
}

/** Logo plus the lowercase "ledjah" wordmark, as on the welcome screen. */
export function Brand({ size = 32, text = 24 }: { size?: number; text?: number }) {
  return (
    <div className="brand"><Logo size={size} /><span className="wordmark" style={{ fontSize: text }}>ledjah</span></div>
  );
}

/* ---------- Layout ---------- */

export function TopBar({ back, close, label, onBack }: { back?: string; close?: string; label?: ReactNode; onBack?: () => void }) {
  const icon = close ? 'close' : 'back';
  const aria = close ? t('Close') : t('Back');
  const target = close ?? back;
  return (
    <header className="topbar">
      {onBack ? (
        <button type="button" className="icon-btn" aria-label={aria} onClick={onBack}><Icon name={icon} stroke={2} /></button>
      ) : target ? (
        <Link href={target} className="icon-btn" aria-label={aria}><Icon name={icon} stroke={2} /></Link>
      ) : <span />}
      {label ? <span className="topbar-label">{label}</span> : <span />}
    </header>
  );
}

export function Progress({ step, of }: { step: number; of: number }) {
  return (
    <div className="progress-row">
      <div className="progress" aria-hidden="true"><div style={{ width: `${Math.round((step / of) * 100)}%` }} /></div>
      <span>{t('{step} of {of}', { step, of })}</span>
    </div>
  );
}

/* ---------- Amount entry ---------- */

const MAX_DIGITS = 9; // up to ₦999,999,999

/** Number-pad state as whole-naira digits. */
export function useAmount(initial: Kobo = 0) {
  const [digits, setDigits] = useState(initial > 0 ? String(Math.floor(initial / 100)) : '');
  const press = useCallback((key: string) => {
    setDigits((d) => {
      if (key === 'del') return d.slice(0, -1);
      const next = (d + key).replace(/^0+/, '');
      return next.length > MAX_DIGITS ? d : next;
    });
  }, []);
  return { digits, kobo: parseNairaDigits(digits), press, set: (k: Kobo) => setDigits(k > 0 ? String(Math.floor(k / 100)) : '') };
}

export function AmountDisplay({ kobo, small }: { kobo: Kobo; small?: boolean }) {
  return (
    <div className={'amount' + (small ? ' sm' : '') + (kobo ? '' : ' placeholder')} aria-live="polite">
      {formatNaira(kobo)}<span className="caret" aria-hidden="true" />
    </div>
  );
}

export function NumberPad({ onPress }: { onPress: (key: string) => void }) {
  // On a computer, the keyboard's digits and Backspace work too (not while typing in a text field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) { onPress(e.key); e.preventDefault(); }
      else if (e.key === 'Backspace') { onPress('del'); e.preventDefault(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onPress]);
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '0'];
  return (
    <div className="numpad" role="group" aria-label={t('Number pad')}>
      {keys.map((k) => (
        <button key={k} type="button" onClick={() => onPress(k)}>{k}</button>
      ))}
      <button type="button" aria-label={t('Delete last digit')} onClick={() => onPress('del')}><Icon name="del" size={22} /></button>
    </div>
  );
}

/* ---------- Choices ---------- */

export function Choice(props: {
  checked: boolean; onSelect: () => void; title: ReactNode; desc?: ReactNode; likely?: boolean; tag?: string; lead?: ReactNode;
  /** Tick boxes (pick several) instead of a radio. */
  multi?: boolean;
}) {
  const tag = props.tag ?? (props.likely ? t('Likely') : undefined);
  return (
    <button type="button" role={props.multi ? 'checkbox' : 'radio'} aria-checked={props.checked} className="choice" onClick={props.onSelect}>
      {props.lead}
      <span className="txt">
        <span className="head">{props.title}{tag && <span className="tag">{tag}</span>}</span>
        {props.desc && <span className="desc">{props.desc}</span>}
      </span>
      <span className="dot" />
    </button>
  );
}

export function Segmented<T extends string>(props: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string; tall?: boolean }) {
  return (
    <div className={'seg' + (props.tall ? ' tall' : '')} role="group" aria-label={props.label}>
      {props.options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={props.value === v} onClick={() => props.onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

export function Sheet({ onClose, children, label, peek }: { onClose: () => void; children: ReactNode; label: string; peek?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className={'sheet-backdrop' + (peek ? ' solid' : '')} onClick={onClose}>
      {peek && <div className="sheet-peek" aria-hidden="true">{peek}</div>}
      <section className="sheet" role="dialog" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <span className="grabber" aria-hidden="true" />
        {children}
      </section>
    </div>
  );
}

/* ---------- "Saved · Undo" toast ---------- */

interface ToastMsg { text: string; undo?: () => void }
const ToastCtx = createContext<(msg: ToastMsg) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  const timer = useRef<number>();
  const show = useCallback((m: ToastMsg) => {
    window.clearTimeout(timer.current);
    setMsg(m);
    timer.current = window.setTimeout(() => setMsg(null), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {msg && (
        <div className="toast" role="status">
          {msg.text}
          {msg.undo && (
            <button type="button" onClick={() => { msg.undo!(); setMsg(null); }}>{t('Undo')}</button>
          )}
        </div>
      )}
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/** A short buzz on save, where the phone supports it. */
export function buzz() {
  try { navigator.vibrate?.(30); } catch { /* not supported */ }
}

/* ---------- Drawer: a swipeable bottom drawer on phones (vaul), a centred dialog on computers ---------- */

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

export function Drawer(props: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const desktop = useMediaQuery('(min-width: 900px)');
  if (desktop) {
    if (!props.open) return null;
    return (
      <Sheet label={props.title} onClose={props.onClose}>
        <h2 className="drawer-title">{props.title}</h2>
        {props.children}
      </Sheet>
    );
  }
  return (
    <Vaul.Root open={props.open} onOpenChange={(o) => { if (!o) props.onClose(); }}>
      <Vaul.Portal>
        <Vaul.Overlay className="drawer-overlay" />
        <Vaul.Content className="drawer" aria-describedby={undefined}>
          <span className="grabber" aria-hidden="true" />
          <Vaul.Title className="drawer-title">{props.title}</Vaul.Title>
          <div className="drawer-body">{props.children}</div>
        </Vaul.Content>
      </Vaul.Portal>
    </Vaul.Root>
  );
}
