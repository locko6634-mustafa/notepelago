// Interface language. English source strings are the keys, so code reads as plain English
// and a missing translation falls back to English.
//
//   t('Open {name}', { name })          → one string
//   n(count, '{n} note', '{n} notes')   → singular/plural, {n} is the formatted number
//
// boot.js (renderer) and main.js (main process) call setLanguage() before anything else is
// imported, so t() is also safe in module-level constants.
import { app } from './tr/app.js';
import { map } from './tr/map.js';
import { notes } from './tr/notes.js';

export const LANGUAGES = { en: 'English', tr: 'Türkçe' };
const CATALOGS = { tr: { ...app, ...map, ...notes } };
const LOCALES = { en: 'en-GB', tr: 'tr-TR' };

let language = 'en';
let catalog = null;
let numbers = new Intl.NumberFormat(LOCALES.en);

export function setLanguage(value) {
  language = Object.hasOwn(LANGUAGES, value) ? value : 'en';
  catalog = CATALOGS[language] ?? null;
  numbers = new Intl.NumberFormat(LOCALES[language]);
  return language;
}

export const getLanguage = () => language;
/** BCP 47 tag for Intl and localeCompare. */
export const locale = () => LOCALES[language];
export const formatNumber = (value) => numbers.format(Number(value) || 0);

const fill = (text, values) => (values
  ? text.replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all))
  : text);

export function t(text, values) {
  return fill((catalog && Object.hasOwn(catalog, text) && catalog[text]) || text, values);
}

/** The plural form is the catalog key; Turkish does not change the noun after a number. */
export function n(count, one, other, values) {
  const text = language === 'en' && count === 1 ? one : t(other);
  return fill(text, { n: formatNumber(count), ...values });
}
