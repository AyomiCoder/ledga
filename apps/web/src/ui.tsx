import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { formatNaira, parseNairaDigits, type EntryType, type Kobo } from '@ledjah/ledger';
import { Link } from 'wouter';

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
  phone: <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />,
  note: (<><path d="M12 9v4M12 17h.01" /><circle cx="12" cy="12" r="9" /></>),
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

/* ---------- Layout ---------- */

export function TopBar({ back, close, label, onBack }: { back?: string; close?: string; label?: ReactNode; onBack?: () => void }) {
  const icon = close ? 'close' : 'back';
  const aria = close ? 'Close' : 'Back';
  const target = close ?? back;
  return (
    <header className="topbar">
      {onBack ? (
        <button type="button" className="icon-btn" aria-label={aria} onClick={onBack}><Icon name={icon} /></button>
      ) : target ? (
        <Link href={target} className="icon-btn" aria-label={aria}><Icon name={icon} /></Link>
      ) : <span />}
      {label ? <span className="topbar-label">{label}</span> : <span />}
    </header>
  );
}

export function Progress({ step, of }: { step: number; of: number }) {
  return (
    <div className="pad" style={{ paddingTop: 14, display: 'flex', alignItems: 'center', gap: 10 }}>
      <div className="progress" aria-hidden="true"><div style={{ width: `${(step / of) * 100}%` }} /></div>
      <span className="small" style={{ fontSize: 12, fontWeight: 500 }}>{step} of {of}</span>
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

export function AmountDisplay({ kobo }: { kobo: Kobo }) {
  return (
    <div className={'amount' + (kobo ? '' : ' placeholder')} aria-live="polite">
      {formatNaira(kobo)}<span className="caret" aria-hidden="true" />
    </div>
  );
}

export function NumberPad({ onPress }: { onPress: (key: string) => void }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '0'];
  return (
    <div className="numpad" role="group" aria-label="Number pad">
      {keys.map((k) => (
        <button key={k} type="button" onClick={() => onPress(k)}>{k}</button>
      ))}
      <button type="button" aria-label="Delete last digit" onClick={() => onPress('del')}><Icon name="del" size={22} /></button>
    </div>
  );
}

/* ---------- Choices ---------- */

export function Choice(props: { checked: boolean; onSelect: () => void; title: ReactNode; desc?: ReactNode; likely?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={props.checked} className="choice" onClick={props.onSelect}>
      <span className="txt">
        <span className="head">{props.title}{props.likely && <span className="tag">Likely</span>}</span>
        {props.desc && <span className="desc">{props.desc}</span>}
      </span>
      <span className="dot" />
    </button>
  );
}

export function Segmented<T extends string>(props: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={props.label}>
      {props.options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={props.value === v} onClick={() => props.onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

export function Sheet({ onClose, children, label }: { onClose: () => void; children: ReactNode; label: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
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
            <button type="button" onClick={() => { msg.undo!(); setMsg(null); }}>Undo</button>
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
