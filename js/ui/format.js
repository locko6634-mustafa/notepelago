// Date, number and search helpers shared by the map and the notes workspace.
import { formatNumber, locale } from '../i18n/index.js';

/** "2026-11-20" → Date at local midnight, or null */
export function parseDay(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "18 Nov 2026" */
export function dayLong(value) {
  const d = value instanceof Date ? value : parseDay(value) || new Date(value);
  if (!d || Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
}

export const num = formatNumber;

/** Folds case and accents for searching. İ, I, ı and i all become "i", so Turkish text matches too. */
export function fold(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}
