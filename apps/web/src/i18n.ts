import { useLiveQuery } from 'dexie-react-hooks';
import { getKV, type Language } from './db';
import { ha } from './i18n/ha';
import { ig } from './i18n/ig';
import { pcm } from './i18n/pcm';
import { yo } from './i18n/yo';

/**
 * Translations. The English text is the key, so screens read naturally and anything not yet
 * translated simply shows in English. Placeholders look like {amount}.
 *
 * Every phrase wrapped in t() must appear in each dictionary; i18n.test.ts checks that.
 */
export type Dict = Record<string, string>;
export const DICTS: Record<Exclude<Language, 'en'>, Dict> = { pcm, yo, ha, ig };

let current: Language = 'en';

export function setLanguage(lang: Language) {
  current = lang;
  if (typeof document !== 'undefined') document.documentElement.lang = lang === 'pcm' ? 'en-NG' : lang;
}

export const currentLanguage = () => current;

export function t(text: string, vars?: Record<string, string | number>): string {
  const out = current === 'en' ? text : DICTS[current][text] ?? text;
  return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : out;
}

/** The locale for dates and times. Pidgin speakers read English dates. */
export function locale(): string {
  const want = { en: 'en-NG', pcm: 'en-NG', yo: 'yo-NG', ha: 'ha-NG', ig: 'ig-NG' }[current];
  // Some phones ship without Yoruba/Hausa/Igbo date names; then use Nigerian English dates.
  return Intl.DateTimeFormat.supportedLocalesOf([want]).length ? want : 'en-NG';
}

/** The chosen language, kept in sync with t(). Call once near the top of the tree. */
export function useLanguage(): Language | undefined {
  const lang = useLiveQuery(async () => (await getKV('language')) ?? 'en', []);
  if (lang) setLanguage(lang);
  return lang;
}
