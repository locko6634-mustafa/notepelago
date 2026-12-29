// Reads one Markdown note: frontmatter, plain text, sections, links, dates. Pure functions, no DOM and no Node.

const MD_LINK = /!?\[([^\]]{0,1000})\]\([^)]{0,2000}\)/g;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const BULLET = /^(?:[-*+]|\d+[.)])\s+(.+)$/;
const LABELLED = /^\*\*([^*]{1,60}?):?\*\*:?\s*(.*)$/;
const DATE = /(\d{4})-(\d{2})-(\d{2})/;

/** "## Title ##" → { level: 2, text: 'Title' }, otherwise null. Linear on any input, unlike one regular expression. */
export function heading(line) {
  const m = /^(#{1,6})\s+(\S.*)$/.exec(line);
  if (!m) return null;
  const text = m[2].trimEnd();
  let end = text.length;
  while (text[end - 1] === '#') end -= 1;
  if (!end) return { level: m[1].length, text: '' };
  return { level: m[1].length, text: end < text.length && /\s/.test(text[end - 1] ?? '') ? text.slice(0, end).trimEnd() : text };
}

export const splitLines = (text) => text.split(/\r\n|\r|\n/);

// ---------------------------------------------------------------- links

/**
 * Splits text into plain parts and [[target#heading|shown]] links, in order.
 * An unclosed or empty pair of brackets is not a link and stays in the plain text.
 * @returns {{ text?: string, target?: string, shown?: string }[]}
 */
export function splitLinks(text) {
  const parts = [];
  let start = 0;
  let pos = text.indexOf('[[');
  while (pos !== -1) {
    const end = text.indexOf(']', pos + 2);
    if (end === -1) break;
    const inner = text.slice(pos + 2, end);
    const bar = inner.indexOf('|');
    const address = bar === -1 ? inner : inner.slice(0, bar);
    const target = address.split('#', 1)[0];
    if (text.startsWith(']]', end) && target) {
      if (pos > start) parts.push({ text: text.slice(start, pos) });
      parts.push({ target, shown: bar === -1 ? '' : inner.slice(bar + 1) });
      start = end + 2;
      pos = text.indexOf('[[', start);
    } else {
      pos = text.indexOf('[[', pos + 1);
    }
  }
  if (start < text.length) parts.push({ text: text.slice(start) });
  return parts;
}

/** Targets of wiki links and of ordinary links to local .md files. */
export function linkTargets(text) {
  // A bar inside a table cell is written "\|", so the target can end with a backslash.
  const out = splitLinks(text).filter((p) => p.target).map((p) => p.target.replace(/\\$/, '').trim());
  for (const m of text.matchAll(/\]\(\s*<?([^)<>\s]{1,1000}?\.md)(?:#[^)>\s]{0,1000})?>?(?:\s+"[^"]{0,1000}")?\s*\)/gi)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue;
    try { out.push(decodeURIComponent(m[1]).replace(/^(?:\.\.?\/)+/, '')); } catch { /* not a valid address */ }
  }
  return out;
}

const linksToText = (text) => splitLinks(text)
  .map((p) => (p.target ? (p.shown || p.target.slice(p.target.lastIndexOf('/') + 1)).trim() : p.text)).join('');

// ---------------------------------------------------------------- text

/** Inline Markdown → plain text on one line. */
export function plain(text) {
  return linksToText(text)
    .replace(MD_LINK, '$1')
    .replace(/<[^>]{1,2000}>/g, ' ')
    .replace(/\[[ xX]\]\s*/g, '')
    .replace(/^[ \t]*#{1,6}\s+/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*{1,3}|_{2,3})(\S(?:.{0,300}?\S)?)\1/g, '$2')
    .replace(/[`*>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function clip(text, limit) {
  const chars = [...text];
  if (chars.length <= limit) return text;
  let cut = chars.slice(0, limit).join('');
  const space = cut.lastIndexOf(' ');
  if (space > limit * 0.6) cut = cut.slice(0, space);
  return `${cut.replace(/[ ,;:—\-(]+$/, '')}…`;
}

export function stripCode(lines) {
  const out = [];
  let open = '';
  for (const line of lines) {
    const [, marks, rest] = FENCE.exec(line.trim()) ?? [];
    if (!open && marks) open = marks;
    else if (!open) out.push(line);
    else if (marks?.startsWith(open) && !rest.trim()) open = '';      // closed by at least as many of the same mark
  }
  return out;
}

// ---------------------------------------------------------------- frontmatter

const unquote = (v) => v.trim().replace(/^(["'])(.*)\1$/, '$2');

/** The small part of YAML that notes use: `key: value`, `[a, b]` and "- item" lists; a JSON object also works. */
export function splitFrontmatter(source) {
  const text = source.replace(/^\ufeff/, '');
  if (!text.startsWith('---')) return { meta: {}, body: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { meta: {}, body: text };
  const raw = text.slice(3, end).trim();
  const after = text.indexOf('\n', end + 4);
  const body = after === -1 ? '' : text.slice(after + 1);
  if (raw.startsWith('{')) {
    try {
      const data = JSON.parse(raw);
      return { meta: data && typeof data === 'object' ? data : {}, body };
    } catch { /* read as lines below */ }
  }
  const meta = Object.create(null);
  let key = '';
  for (const line of splitLines(raw)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && key) {
      if (!Array.isArray(meta[key])) {
        if (meta[key]) continue;
        meta[key] = [];
      }
      meta[key].push(unquote(item[1]));
      continue;
    }
    const at = line.indexOf(':');
    if (at < 1 || /^[\s-]/.test(line)) continue;
    key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    const list = /^\[(?!\[)(.*)\]$/.exec(value);
    meta[key] = list ? list[1].split(',').map(unquote).filter(Boolean) : unquote(value);
  }
  return { meta, body };
}

export function tagsOf(meta) {
  const raw = meta.tags ?? meta.tag;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  return list.filter((v) => typeof v === 'string').map((v) => v.replace(/^#/, '').trim()).filter(Boolean);
}

const TAG = /(^|[\s(,;])#([\p{L}\p{N}_\-/]+)/gu;

/** Tags written in one line of text; "#12" is a number, not a tag. */
export function tagsInLine(line) {
  if (!line.includes('#')) return [];
  return [...line.replace(/`[^`\n]*`/g, ' ').matchAll(TAG)].map((m) => m[2].replace(/[/-]+$/, '')).filter((tag) => /[^\d/]/u.test(tag));
}

export function aliasesOf(meta) {
  const raw = meta.aliases ?? meta.alias;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return list.filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
}

// ---------------------------------------------------------------- dates ("YYYY-MM-DD" strings compare correctly)

const pad = (v) => String(v).padStart(2, '0');

export function isoDay(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? `${year}-${pad(month)}-${pad(day)}` : null;
}

export const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** First YYYY-MM-DD in the value, or null; a day that is not in the calendar is null. */
export function findDay(value) {
  const m = typeof value === 'string' ? DATE.exec(value) : null;
  return m ? isoDay(+m[1], +m[2], +m[3]) : null;
}

export function firstDay(meta, keys) {
  for (const key of keys) {
    const day = findDay(meta[key]);
    if (day) return day;
  }
  return null;
}

const MONTHS = ['jan|january|ocak', 'feb|february|subat', 'mar|march|mart', 'apr|april|nisan', 'may|mayis', 'jun|june|haziran',
  'jul|july|temmuz', 'aug|august|agustos', 'sep|sept|september|eylul', 'oct|october|ekim', 'nov|november|kasim', 'dec|december|aralik'];
const MONTH_OF = new Map(MONTHS.flatMap((names, i) => names.split('|').map((name) => [name, i + 1])));
const TURKISH_MONTHS = ['ocak', 'subat', 'mart', 'nisan', 'mayis', 'haziran', 'temmuz', 'agustos', 'eylul', 'ekim', 'kasim', 'aralik'];
const NAMES = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length);
// Turkish adds suffixes to the month ("5 Mart'ta", "5 Martta"), English does not.
const DAY_MONTH = new RegExp(`\\b(\\d{1,2})(?:\\s*[-–—]\\s*(\\d{1,2}))?\\s+(?:(${TURKISH_MONTHS.join('|')})[a-z]*|(${NAMES.join('|')})\\b)(?:\\s+(\\d{4}))?`);
const MONTH_DAY = new RegExp(`\\b(${NAMES.join('|')})\\s+(\\d{1,2})\\b(?:,?\\s+(\\d{4}))?`);

/** "19 December", "Dec 19, 2026", "16-20 Kasım" (last day) → day; without a year, the next one after `created`. */
export function writtenDay(text, created) {
  const folded = text.toLowerCase().replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let m = DAY_MONTH.exec(folded);
  let [day, month, year] = m ? [m[2] || m[1], m[3] || m[4], m[5]] : [];
  if (!m) {
    m = MONTH_DAY.exec(folded);
    if (!m) return null;
    [, month, day, year] = m;
  }
  const at = MONTH_OF.get(month);
  if (year) return isoDay(+year, at, +day);
  const first = +created.slice(0, 4);
  const same = isoDay(first, at, +day);
  return same && Date.parse(same) < Date.parse(created) - 60 * 86400000 ? isoDay(first + 1, at, +day) : same;
}

// ---------------------------------------------------------------- page

/** H2/H3 sections; with fewer than two, the top level bullets (at most ten); otherwise the page itself. */
function readIdeas(lines, title, text) {
  const sections = [];
  let current = null;
  for (const line of lines) {
    const h = heading(line);
    if (h && h.level <= 3) {
      current = h.level >= 2 ? { title: plain(h.text), lines: [] } : null;
      if (current) sections.push(current);
    } else current?.lines.push(line);
  }
  const named = sections.filter((s) => s.title);
  if (named.length >= 2) return named.map((s) => ({ title: clip(s.title, 90), excerpt: clip(plain(s.lines.join('\n')), 160) }));

  const bullets = [];
  for (const line of lines) {
    const m = BULLET.exec(line);
    if (!m) continue;
    const raw = m[1].replace(/^\[[ xX]\]\s*/, '');
    const labelled = LABELLED.exec(raw);
    const body = plain(labelled ? labelled[2] : raw);
    const name = labelled ? plain(labelled[1]) : body;
    if (name) bullets.push({ title: clip(name, 80), excerpt: clip(body || name, 160) });
    if (bullets.length >= 10) break;
  }
  if (bullets.length) return bullets;
  return [{ title, excerpt: clip(text, 160) || title }];
}

/**
 * @param {{ path: string, text: string, modified: string, git?: { first: string, last: string } }} file
 *   modified: local day of the last write; git: first and last commit day, absent when unknown or uncommitted
 */
export function readNote({ path, text, modified, git }, { titleFields }) {
  const { meta, body } = splitFrontmatter(text);
  const lines = stripCode(splitLines(body));
  const h1 = lines.findIndex((line) => heading(line)?.level === 1);
  const stem = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');

  let title = titleFields.map((k) => meta[k]).find((v) => typeof v === 'string' && v) ?? '';
  if (!title && h1 !== -1) title = plain(heading(lines[h1]).text);
  title = clip(title.trim() || stem, 120);

  const words = plain(lines.filter((_, i) => i !== h1).join('\n'));
  const named = findDay(stem);
  let created = firstDay(meta, ['created_at', 'created', 'date']) ?? named ?? git?.first ?? modified;
  const updated = firstDay(meta, ['updated_at', 'updated', 'modified']) ?? named ?? git?.last ?? modified;
  if (created > updated) created = updated;
  const tags = [...new Set([...tagsOf(meta), ...lines.filter((line) => !heading(line)).flatMap(tagsInLine)])];
  const aliases = aliasesOf(meta);

  return {
    page: {
      id: path.replace(/\.md$/i, ''), title, path, created, updated, excerpt: clip(words, 320), ideas: readIdeas(lines, title, words),
      ...(tags.length ? { tags } : {}), ...(aliases.length ? { aliases } : {}),
    },
    meta,
    body,
    lines,
  };
}
