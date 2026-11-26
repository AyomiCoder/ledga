import { formatNaira, liveEntries, posOf, summarizeDay, type Entry, type Kobo } from '@ledjah/ledger';
import { dateLabel, entryLabel, shownInBook, timeLabel } from './copy';
import type { Business, StoredDay } from './db';
import { locale, t } from './i18n';
import { namedDayPos } from './pos';

/**
 * The day book as a receipt-style picture: logo, the page's opening balances, every entry with its
 * time and charge, the totals, and the counted closing. Drawn on a canvas so it works offline and
 * can be shared to WhatsApp or saved. All text comes through t(), so it follows the app language.
 */

const W = 440; // CSS px; drawn at 3x for sharp text
const SCALE = 3;
const PAD = 28;
const INK = '#0F1A14';
const MUTED = '#5E6A62';
const FAINT = '#8A948D';
const GREEN = '#0F6B43';
const RED = '#B42318';
const LEMON = '#E2F36B';
const PAPER = '#FFFFFF';

type Row =
  | { kind: 'logo' }
  | { kind: 'center'; text: string; size: number; weight: number; color?: string }
  | { kind: 'gap'; h: number }
  | { kind: 'rule' }
  | { kind: 'heading'; text: string }
  | { kind: 'pair'; left: string; right: string; strong?: boolean; color?: string; size?: number }
  | { kind: 'entry'; time: string; label: string; sub: string; amount: string; extra: string; extraColor: string };

const HEIGHT: Record<Row['kind'], number> = { logo: 58, center: 0, gap: 0, rule: 22, heading: 30, pair: 24, entry: 42 };
const rowHeight = (r: Row) => (r.kind === 'gap' ? r.h : r.kind === 'center' ? r.size + 10 : HEIGHT[r.kind]);

export async function renderDayBook(input: {
  day: StoredDay;
  entries: Entry[];
  business: Business | null | undefined;
  pending: number;
}): Promise<HTMLCanvasElement> {
  const { day, business } = input;
  const s = summarizeDay(day, input.entries);
  const pos = namedDayPos(day, business);
  const many = pos.length > 1;
  const live = liveEntries(input.entries).filter((e) => e.dayId === day.id && shownInBook(e));
  const posLabel = (e: Entry) => pos.find((p) => p.id === posOf(day, e))?.label ?? '';

  const rows: Row[] = [
    { kind: 'logo' },
    { kind: 'center', text: business?.name ?? 'Ledjah', size: 16, weight: 600 },
    { kind: 'center', text: t('Day book'), size: 13, weight: 500, color: MUTED },
    { kind: 'center', text: `${t('Page {n}', { n: day.pageNo })} · ${dateLabel(day.date)}`, size: 13, weight: 500, color: MUTED },
    { kind: 'rule' },
    { kind: 'heading', text: t('Opening') },
    { kind: 'pair', left: t('Cash'), right: formatNaira(day.openingCash) },
    ...pos.map((p): Row => ({ kind: 'pair', left: many ? p.label : t('POS balance'), right: formatNaira(p.opening) })),
    { kind: 'rule' },
    { kind: 'heading', text: `${t('Entries')} (${live.length})` },
  ];
  if (live.length === 0) rows.push({ kind: 'pair', left: t('No entries'), right: '' });
  for (const e of live) {
    const { amount, extra, color } = describe(e, many ? posLabel(e) : undefined);
    const sub = [many && e.type !== 'expense' && e.type !== 'adjustment' ? posLabel(e) : '', e.customerPhone ?? ''].filter(Boolean).join(' · ');
    rows.push({ kind: 'entry', time: timeLabel(e.createdAt), label: entryLabel(e), sub, amount, extra, extraColor: color });
  }
  rows.push(
    { kind: 'rule' },
    { kind: 'heading', text: t('Totals') },
    { kind: 'pair', left: t('Charges'), right: formatNaira(s.charges) },
  );
  if (s.fees) rows.push({ kind: 'pair', left: t('POS fees'), right: formatNaira(-s.fees) });
  if (s.expenses) rows.push({ kind: 'pair', left: t('Expenses'), right: formatNaira(-s.expenses) });
  rows.push({ kind: 'pair', left: t('Profit today'), right: formatNaira(s.profit), strong: true, size: 16, color: s.profit < 0 ? RED : GREEN });
  if (s.missing) rows.push({ kind: 'pair', left: t('Missing money'), right: formatNaira(-s.missing), color: RED });
  if (input.pending) rows.push({ kind: 'pair', left: t('Still pending'), right: String(input.pending) });
  rows.push({ kind: 'rule' }, { kind: 'heading', text: day.closedAt ? t('Closing (counted)') : t('Now (expected)') });
  rows.push({ kind: 'pair', left: t('Cash'), right: formatNaira(day.closedAt ? day.closingCash ?? 0 : s.expectedCash) });
  if (day.closedAt) {
    for (const p of pos) rows.push({ kind: 'pair', left: many ? p.label : t('POS balance'), right: formatNaira(p.closing ?? 0) });
  } else {
    rows.push({ kind: 'pair', left: t('POS balance'), right: formatNaira(s.expectedFloat) });
  }
  rows.push(
    { kind: 'rule' },
    { kind: 'center', text: day.closedAt ? t('Page {n} is balanced', { n: day.pageNo }) : t('Page still open'), size: 13, weight: 600, color: day.closedAt ? GREEN : MUTED },
    { kind: 'center', text: new Date().toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }), size: 11, weight: 400, color: FAINT },
    { kind: 'center', text: t('Your POS book, always balanced.'), size: 11, weight: 400, color: FAINT },
    { kind: 'gap', h: 18 },
  );

  await Promise.all(['400 13px Geist', '500 13px Geist', '600 13px Geist', '700 24px Geist', '600 13px "Geist Mono"'].map((f) => document.fonts.load(f).catch(() => undefined)));

  const H = PAD + rows.reduce((h, r) => h + rowHeight(r), 0) + 12;
  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const g = canvas.getContext('2d')!;
  g.scale(SCALE, SCALE);

  // Paper with a torn (zigzag) bottom edge, on a soft background.
  g.fillStyle = '#F6F7F3';
  g.fillRect(0, 0, W, H);
  g.fillStyle = PAPER;
  g.beginPath();
  g.moveTo(0, 0); g.lineTo(W, 0); g.lineTo(W, H - 10);
  for (let x = W; x > 0; x -= 12) { g.lineTo(x - 6, H); g.lineTo(x - 12, H - 10); }
  g.closePath();
  g.fill();

  let y = PAD;
  const mono = (w: number, size: number) => // times only: Geist Mono has no ₦ sign
    `${w} ${size}px "Geist Mono", ui-monospace, monospace`;
  const sans = (w: number, size: number) => `${w} ${size}px Geist, system-ui, sans-serif`;
  for (const r of rows) {
    switch (r.kind) {
      case 'logo': {
        const size = 34;
        const wordW = (() => { g.font = sans(700, 24); return g.measureText('ledjah').width; })();
        const x0 = (W - (size + 10 + wordW)) / 2;
        drawLogo(g, x0, y, size);
        g.fillStyle = INK; g.font = sans(700, 24); g.textBaseline = 'middle'; g.textAlign = 'left';
        g.fillText('ledjah', x0 + size + 10, y + size / 2 + 1);
        break;
      }
      case 'center':
        g.fillStyle = r.color ?? INK; g.font = sans(r.weight, r.size); g.textAlign = 'center'; g.textBaseline = 'top';
        g.fillText(r.text, W / 2, y);
        break;
      case 'rule':
        g.strokeStyle = '#C9CEC6'; g.setLineDash([4, 4]); g.lineWidth = 1;
        g.beginPath(); g.moveTo(PAD, y + 11); g.lineTo(W - PAD, y + 11); g.stroke(); g.setLineDash([]);
        break;
      case 'heading':
        g.fillStyle = INK; g.font = sans(600, 12); g.textAlign = 'left'; g.textBaseline = 'top';
        g.fillText(r.text.toUpperCase(), PAD, y + 8);
        g.fillStyle = LEMON; g.fillRect(PAD, y + 24, 18, 2);
        break;
      case 'pair':
        g.textBaseline = 'top';
        g.fillStyle = MUTED; g.font = sans(r.strong ? 600 : 400, 13); g.textAlign = 'left';
        g.fillText(r.left, PAD, y + 4);
        g.fillStyle = r.color ?? INK; g.font = sans(600, r.size ?? 14); g.textAlign = 'right';
        g.fillText(r.right, W - PAD, y + (r.size ? 2 : 4));
        break;
      case 'entry':
        g.textBaseline = 'top'; g.textAlign = 'left';
        g.fillStyle = FAINT; g.font = mono(500, 11); g.fillText(r.time, PAD, y + 4);
        g.fillStyle = INK; g.font = sans(500, 13); g.fillText(clip(g, r.label, 190), PAD + 74, y + 2);
        if (r.sub) { g.fillStyle = FAINT; g.font = sans(400, 11); g.fillText(clip(g, r.sub, 190), PAD + 74, y + 20); }
        g.textAlign = 'right';
        g.fillStyle = INK; g.font = sans(600, 14); g.fillText(r.amount, W - PAD, y + 1);
        g.fillStyle = r.extraColor; g.font = sans(500, 11); g.fillText(r.extra, W - PAD, y + 20);
        break;
      case 'gap':
        break;
    }
    y += rowHeight(r);
  }
  return canvas;
}

function describe(e: Entry, pos?: string): { amount: string; extra: string; color: string } {
  if (e.status === 'pending') return { amount: formatNaira(e.amount), extra: t('Pending'), color: '#9A5A06' };
  if (e.type === 'expense') return { amount: formatNaira(-e.amount), extra: t('Expense'), color: FAINT };
  if (e.type === 'adjustment') {
    const delta: Kobo = (e.cashDelta ?? 0) + (e.floatDelta ?? 0);
    return { amount: formatNaira(delta, { sign: true }), extra: e.cashDelta ? t('Cash') : pos ?? t('POS balance'), color: FAINT };
  }
  if (e.charge > 0) return { amount: formatNaira(e.amount), extra: formatNaira(e.charge, { sign: true }), color: GREEN };
  return { amount: formatNaira(e.amount), extra: t('No charge'), color: FAINT };
}

function clip(g: CanvasRenderingContext2D, text: string, max: number): string {
  if (g.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && g.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s + '…';
}

/** The Ledjah mark, exactly as in the logo SVG (64×64 viewBox). */
function drawLogo(g: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const k = size / 64;
  g.save();
  g.translate(x, y);
  g.scale(k, k);
  g.fillStyle = INK;
  g.beginPath();
  g.roundRect(0, 0, 64, 64, 17);
  g.fill();
  g.strokeStyle = LEMON; g.lineWidth = 7; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(22, 16); g.lineTo(22, 45); g.lineTo(44, 28); g.stroke();
  g.fillStyle = '#FFFFFF';
  g.beginPath(); g.arc(44, 45, 4.5, 0, Math.PI * 2); g.fill();
  g.restore();
}

/** Shares the picture (WhatsApp etc.) where the phone supports it, otherwise downloads it. */
export async function shareDayBook(canvas: HTMLCanvasElement, day: StoredDay, mode: 'share' | 'download'): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('no image'))), 'image/png'));
  const name = `ledjah-page-${day.pageNo}-${day.date}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  if (mode === 'share' && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: t('Day book') });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return 'downloaded';
}
