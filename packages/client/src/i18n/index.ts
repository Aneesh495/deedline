import { en } from './en.ts';
import type { Key } from './en.ts';

export type { Key };

type Catalog = Record<Key, string>;
const catalogs: Record<string, Catalog> = { en };
let active: Catalog = en;

export function setLanguage(lang: string): void {
  active = catalogs[lang] ?? en;
}

/** Look up a string and fill {placeholders}. Missing params render as-is. */
export function t(key: Key, params?: Record<string, string | number>): string {
  const s = active[key] ?? en[key] ?? key;
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

const fmt = new Intl.NumberFormat('en-US');

/** Play money with the board's currency symbol. */
export function money(n: number, symbol = 'Đ'): string {
  return `${symbol}${fmt.format(n)}`;
}
