import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTS, setLanguage, t } from './i18n';

/** Every phrase the screens pass to t(), plus the label tables in copy.ts. */
function phrasesInSource(): string[] {
  const root = new URL(".", import.meta.url).pathname;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) { if (f !== 'i18n') walk(p); }
      else if (/\.tsx?$/.test(f) && !f.endsWith('.test.ts')) files.push(p);
    }
  };
  walk(root);
  const found = new Set<string>();
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)) found.add((m[1] ?? m[2]!).replace(/\\'/g, "'"));
    for (const m of src.matchAll(/\bt\(\w[^?]*\?\s*'([^']*)'\s*:\s*'([^']*)'/g)) { found.add(m[1]!); found.add(m[2]!); }
  }
  const copy = readFileSync(join(root, 'copy.ts'), 'utf8');
  for (const table of ['TYPE_LABEL', 'REASON_LABEL']) {
    const body = new RegExp(`${table}[^{]*\\{([\\s\\S]*?)\\};`).exec(copy)![1]!;
    for (const m of body.matchAll(/:\s*'([^']*)'/g)) found.add(m[1]!);
  }
  for (const m of copy.matchAll(/(?:short|tried):\s*'([^']*)'/g)) found.add(m[1]!);
  return [...found];
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

describe('translations', () => {
  const phrases = phrasesInSource();

  it('finds the phrases', () => {
    expect(phrases.length).toBeGreaterThan(200);
  });

  for (const [lang, dict] of Object.entries(DICTS)) {
    it(`${lang} translates every phrase on screen`, () => {
      expect(phrases.filter((p) => !(p in dict))).toEqual([]);
    });
    it(`${lang} keeps every placeholder`, () => {
      const bad = Object.entries(dict).filter(([en, tr]) => placeholders(en) !== placeholders(tr)).map(([en]) => en);
      expect(bad).toEqual([]);
    });
  }

  it('fills placeholders and falls back to English', () => {
    setLanguage('pcm');
    expect(t('Page {n}', { n: 3 })).toContain('3');
    expect(t('A phrase nobody translated')).toBe('A phrase nobody translated');
    setLanguage('en');
    expect(t('Page {n}', { n: 3 })).toBe('Page 3');
  });
});
