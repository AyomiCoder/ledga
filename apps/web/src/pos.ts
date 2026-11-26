import { dayPos, MAIN_POS, type Day, type DayPos, type Kobo } from '@ledjah/ledger';
import { PROVIDER_LABEL } from './copy';
import { t } from './i18n';
import type { Business, PosAccount, Provider } from './db';

/** The agent's POS list. Businesses from before several POS existed have one, called "main". */
export function posAccounts(b: Business | null | undefined): PosAccount[] {
  if (!b) return [];
  if (b.pos && b.pos.length) return b.pos;
  return [{ id: MAIN_POS, provider: b.provider, name: b.providerOther }];
}

/** "Moniepoint", "OPay", or the name typed for "Other". */
export function posName(p: { provider: string; name?: string | null }): string {
  if (p.provider === 'other') return p.name?.trim() || t('Other');
  return PROVIDER_LABEL[p.provider as Provider] ?? p.provider;
}

/** The page's POS list, named. Old pages fall back to the business's POS names. */
export function namedDayPos(day: Day, business: Business | null | undefined): Array<DayPos & { label: string }> {
  const accounts = posAccounts(business);
  return dayPos(day).map((p) => {
    const acct = p.id === MAIN_POS && p.provider === 'other' && !p.name ? accounts.find((a) => a.id === p.id) : undefined;
    return { ...p, label: posName(acct ?? p) };
  });
}

/** A page's POS list built from the agent's accounts and their opening balances. */
export function openingPos(accounts: PosAccount[], floats: Record<string, Kobo>): DayPos[] {
  return accounts.map((a) => ({ id: a.id, provider: a.provider, name: a.name ?? null, opening: floats[a.id] ?? 0, closing: null }));
}

/** A new account id that isn't taken yet. */
export function newPosId(provider: Provider, taken: PosAccount[]): string {
  const ids = new Set(taken.map((a) => a.id));
  if (!ids.has(provider)) return provider;
  for (let i = 2; ; i++) if (!ids.has(`${provider}-${i}`)) return `${provider}-${i}`;
}
