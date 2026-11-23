import type { Kobo } from './types';

/** ₦ amount → kobo. Rounds to the nearest kobo so 0.1 + 0.2 style errors never leak in. */
export function naira(amount: number): Kobo {
  return Math.round(amount * 100);
}

const grouped = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 });

/** "₦1,500", "−₦250", "₦12.50" (kobo shown only when there are some). */
export function formatNaira(kobo: Kobo, opts: { sign?: boolean } = {}): string {
  const neg = kobo < 0;
  const abs = Math.abs(kobo);
  const whole = Math.floor(abs / 100);
  const rest = abs % 100;
  const body = '₦' + grouped.format(whole) + (rest ? '.' + String(rest).padStart(2, '0') : '');
  if (neg) return '−' + body;
  if (opts.sign && kobo > 0) return '+' + body;
  return body;
}

/** Digits typed on the number pad (whole naira) → kobo. Empty or invalid → 0. */
export function parseNairaDigits(digits: string): Kobo {
  const clean = digits.replace(/[^0-9]/g, '');
  if (!clean) return 0;
  return naira(Number(clean));
}
