// Pure text helpers without DOM (tested in Node), shared by the editor and the reading view.
import { heading as readHeading } from '../../graph/markdown.js';
import { fold } from '../../ui/format.js';

// ---------------------------------------------------------------- line endings / BOM

const BOM = '﻿';

/**
  * Detects the format of the file and produces the text for the editor.
  * - bom: true when the file starts with U+FEFF (removed from the text, added back on save)
  * - eol: 'lf' | 'crlf' | 'mixed'. In a pure CRLF file the text is converted to LF and back to CRLF
  *   on save. A mixed file (or one with bare CR) is left as it is: the editor then treats only "\n"
  *   as a line break and keeps every "\r".
 */
export function decodeContent(raw) {
  const s = String(raw ?? '');
  const bom = s.startsWith(BOM);
  let body = bom ? s.slice(1) : s;
  const crlf = countMatches(body, /\r\n/g);
  const cr = countMatches(body, /\r/g); // includes the \r of CRLF
  const lf = countMatches(body, /\n/g); // includes the \n of CRLF
  let eol = 'lf';
  if (cr === 0) eol = 'lf';
  else if (crlf === cr && crlf === lf) eol = 'crlf';
  else eol = 'mixed';
  if (eol === 'crlf') body = body.replace(/\r\n/g, '\n');
  return { text: body, format: { bom, eol } };
}

/** Reverse of decodeContent: turns editor text back into the format on disk. */
export function encodeContent(text, format) {
  let s = String(text ?? '');
  if (format?.eol === 'crlf') s = s.replace(/\r?\n/g, '\r\n');
  if (format?.bom) s = BOM + s;
  return s;
}

function countMatches(s, re) {
  let n = 0;
  re.lastIndex = 0;
  while (re.exec(s)) n++;
  return n;
}

// ---------------------------------------------------------------- frontmatter

const FM_OPEN = /^---[ \t]*$/;
const FM_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;

/**
  * Finds the `---` … `---` block at the start of the file.
  * Returns null or { raw, startLine:0, endLine (closing line, 0 based), bodyStart (character),
  *   data (object when it can be parsed), kind: 'json'|'yaml'|'empty'|'invalid' }
 */
export function parseFrontmatter(text) {
  const s = String(text ?? '');
  if (!s.startsWith('---')) return null;
  const lines = s.split('\n');
  if (!FM_OPEN.test(stripCR(lines[0]))) return null;
  let pos = lines[0].length + 1;
  for (let i = 1; i < lines.length; i++) {
    const l = stripCR(lines[i]);
    if (FM_CLOSE.test(l)) {
      const raw = lines.slice(1, i).map(stripCR).join('\n');
      const bodyStart = Math.min(s.length, pos + lines[i].length + 1);
      return { raw, startLine: 0, endLine: i, endOffset: pos + lines[i].length, bodyStart, ...parseProps(raw) };
    }
    pos += lines[i].length + 1;
  }
  return null;
}

function stripCR(l) {
  return l.endsWith('\r') ? l.slice(0, -1) : l;
}

/** Parses frontmatter: JSON first, then a simple YAML-like syntax. */
export function parseProps(raw) {
  const t = raw.trim();
  if (!t) return { kind: 'empty', data: {} };
  if (t.startsWith('{')) {
    try {
      const data = JSON.parse(t);
      if (data && typeof data === 'object' && !Array.isArray(data)) return { kind: 'json', data };
    } catch { /* fall through to YAML */ }
  }
  const data = parseSimpleYaml(raw);
  return data ? { kind: 'yaml', data } : { kind: 'invalid', data: null };
}

/** Flat `key: value` pairs, inline [a, b] lists and `- x` list items only. */
export function parseSimpleYaml(raw) {
  const out = {};
  let lastKey = null;
  let ok = false;
  for (const line0 of raw.split('\n')) {
    const line = stripCR(line0);
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = /^\s+-\s*(.*)$/.exec(line) || (lastKey && /^-\s+(.*)$/.exec(line));
    if (item && lastKey) {
      if (!Array.isArray(out[lastKey])) out[lastKey] = out[lastKey] == null || out[lastKey] === '' ? [] : [out[lastKey]];
      out[lastKey].push(yamlScalar(item[1]));
      continue;
    }
    const kv = /^([^:\s][^:]*?)\s*:(?:\s+(.*)|\s*)$/.exec(line);
    if (kv) {
      ok = true;
      lastKey = kv[1].trim().replace(/^["']|["']$/g, '');
      const v = (kv[2] ?? '').trim();
      if (v.startsWith('[') && v.endsWith(']')) {
        out[lastKey] = v.slice(1, -1).split(',').map((x) => yamlScalar(x.trim())).filter((x) => x !== '');
      } else out[lastKey] = v === '' ? null : yamlScalar(v);
      continue;
    }
    if (lastKey && /^\s+\S/.test(line) && typeof out[lastKey] === 'string') {
      out[lastKey] += ' ' + line.trim();
      continue;
    }
    return null; // unknown line
  }
  return ok ? out : null;
}

function yamlScalar(v) {
  if (/^".*"$/.test(v) || /^'.*'$/.test(v)) return v.slice(1, -1);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

/** Where writing starts when a note is opened: below the properties and the title, at the end of a new note. */
export function startOffset(text) {
  const s = String(text ?? '');
  let pos = parseFrontmatter(s)?.bodyStart ?? 0;
  let titled = false;
  while (pos < s.length) {
    const end = s.indexOf('\n', pos);
    const line = s.slice(pos, end === -1 ? s.length : end).trim();
    if (line && (titled || readHeading(line)?.level !== 1)) return pos;
    if (line) titled = true;
    if (end === -1) return s.length;
    pos = end + 1;
  }
  return s.length;
}

// ---------------------------------------------------------------- task boxes

const TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX\-/])\](?=\s|$)/;
/** Adds "- [ ] title 📅 day" to the end of a note: below a list that ends it, otherwise after an empty line. */
export function appendTask(text, title, day) {
  const s = String(text ?? '');
  const open = openFence(s);
  if (open !== -1) return appendTask(s.slice(0, open), title, day) + '\n' + s.slice(open); // text in a code block is no task
  const body = s.trimEnd();
  const last = body.slice(body.lastIndexOf('\n') + 1);
  const breaks = s.slice(body.length).split('\n').length - 1; // what the note already ends with stays
  const wanted = !body ? 0 : LIST_RE.test(last) ? 1 : 2;
  return `${s}${'\n'.repeat(Math.max(0, wanted - breaks))}${taskLine(title, day)}\n`;
}

/** Where a code block starts that is never closed, or -1. */
function openFence(text) {
  let mark = '';
  let start = -1;
  let at = 0;
  for (const line of text.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(stripCR(line));
    if (m && !mark && !(m[1][0] === '`' && m[2].includes('`'))) [mark, start] = [m[1], at];
    else if (m && mark && m[1][0] === mark[0] && m[1].length >= mark.length && !m[2].trim()) mark = '';
    at += line.length + 1;
  }
  return mark ? start : -1;
}

/** One task on one line; the date is written the way Obsidian Tasks does. */
export const taskLine = (title, day) => `- [ ] ${title.replace(/\s+/g, ' ').trim()}${day ? ` 📅 ${day}` : ''}`;

const LIST_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)/;

/** Sets the task box on a line (0 based). Leaves the text alone when the line is not a task. */
export function setTaskAtLine(text, line, checked) {
  const parts = text.split(/(\r\n|\r|\n)/); // line, line end, line… A single \r ends a line in the reading view too.
  const at = line * 2;
  const m = line >= 0 && at < parts.length && TASK_RE.exec(parts[at]);
  if (!m) return text;
  parts[at] = `${m[1]}[${checked ? 'x' : ' '}]${parts[at].slice(m[0].length)}`;
  return parts.join('');
}

/**
  * What Ctrl+Enter does to one line; returns the new text.
  * task → check or uncheck; list item → make it a task; plain line → prepend "- [ ] ".
 */
export function cycleTaskLine(lineText) {
  const t = TASK_RE.exec(lineText);
  if (t) {
    const checked = t[2] !== ' ';
    return t[1] + '[' + (checked ? ' ' : 'x') + ']' + lineText.slice(t[0].length);
  }
  const l = LIST_RE.exec(lineText);
  if (l) return l[1] + '[ ] ' + lineText.slice(l[0].length);
  const ind = /^\s*/.exec(lineText)[0];
  return ind + '- [ ] ' + lineText.slice(ind.length);
}

// ---------------------------------------------------------------- wikilink

/** "target#heading|alias" → { target, heading, alias, blockId } */
export function parseWikilinkInner(inner) {
  let s = String(inner);
  let alias = null;
  const bar = s.indexOf('|');
  if (bar >= 0) {
    alias = s.slice(bar + 1);
    s = s.slice(0, bar);
  }
  let heading = null;
  let blockId = null;
  const hash = s.indexOf('#');
  if (hash >= 0) {
    const h = s.slice(hash + 1);
    s = s.slice(0, hash);
    if (h.startsWith('^')) blockId = h.slice(1);
    else heading = h.split('#').filter(Boolean).pop() ?? h;
  }
  return { target: s.trim(), heading: heading?.trim() || null, alias: alias?.trim() || null, blockId };
}

/** All [[…]] and ![[…]] links in the text. */
export function findWikilinks(text) {
  const out = [];
  const re = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
  let m;
  while ((m = re.exec(text))) {
    out.push({ from: m.index, to: m.index + m[0].length, embed: m[1] === '!', ...parseWikilinkInner(m[2]) });
  }
  return out;
}

/** The wikilink (or Markdown link) that covers a column of the line. */
export function linkAt(lineText, col) {
  for (const w of findWikilinks(lineText)) {
    if (col >= w.from && col <= w.to) return { kind: 'wiki', ...w };
  }
  const re = /\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(lineText))) {
    if (col >= m.index && col <= m.index + m[0].length) return { kind: 'md', from: m.index, to: m.index + m[0].length, text: m[1], url: m[2] };
  }
  const u = /https?:\/\/[^\s<>()\]]+/g;
  while ((m = u.exec(lineText))) {
    if (col >= m.index && col <= m.index + m[0].length) return { kind: 'url', from: m.index, to: m.index + m[0].length, url: m[0] };
  }
  return null;
}

// ---------------------------------------------------------------- outline

/** Headings: ATX (# …) and setext; fenced code and frontmatter are skipped. line is 0 based. */
export function extractOutline(text) {
  const out = [];
  const lines = String(text).split('\n');
  let i = 0;
  const fm = parseFrontmatter(text);
  if (fm) i = fm.endLine + 1;
  let fence = null;
  for (; i < lines.length; i++) {
    const l = stripCR(lines[i]);
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^\s{0,3}[`~]+\s*$/.test(l)) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    const m = /^\s{0,3}(#{1,6})(?:[ \t]|$)/.exec(l);
    if (m) {
      out.push({ level: m[1].length, text: cleanHeading(readHeading(l.trimStart())?.text ?? ''), line: i });
      continue;
    }
    if (i + 1 < lines.length && l.trim() && !/^\s{4}/.test(l) && !LIST_RE.test(l) && !/^\s*>/.test(l)) {
      const n = stripCR(lines[i + 1]);
      if (/^\s{0,3}=+\s*$/.test(n)) {
        out.push({ level: 1, text: cleanHeading(l.trim()), line: i });
        i++;
      } else if (/^\s{0,3}-+\s*$/.test(n) && n.trim().length >= 2) {
        out.push({ level: 2, text: cleanHeading(l.trim()), line: i });
        i++;
      }
    }
  }
  return out;
}

function cleanHeading(s) {
  return s
    .replace(/\[\[([^\]|]{0,1000}\|)?([^\]]{0,1000})\]\]/g, '$2')
    .replace(/\[([^\]]{0,1000})\]\([^)]{0,2000}\)/g, '$1')
    .replace(/(\*\*|__|==|~~|`)/g, '')
    .trim();
}

/** The section of a heading, heading line included. */
export function sectionByHeading(text, heading) {
  const lines = String(text).split('\n');
  const outline = extractOutline(text);
  const want = normHeading(heading);
  const idx = outline.findIndex((h) => normHeading(h.text) === want);
  if (idx < 0) return null;
  const h = outline[idx];
  let end = lines.length;
  for (let j = idx + 1; j < outline.length; j++) {
    if (outline[j].level <= h.level) {
      end = outline[j].line;
      break;
    }
  }
  return { text: lines.slice(h.line, end).join('\n'), line: h.line };
}

/** The paragraph that ends with ^block-id. */
export function blockById(text, id) {
  const lines = String(text).split('\n');
  const re = new RegExp('\\s\\^' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$');
  const i = lines.findIndex((l) => re.test(stripCR(l)));
  if (i < 0) return null;
  let s = i;
  while (s > 0 && stripCR(lines[s - 1]).trim() && !/^\s*([-*+]|\d+[.)])\s/.test(lines[s])) s--;
  return { text: lines.slice(s, i + 1).join('\n').replace(re, ''), line: s };
}

export function normHeading(s) {
  return fold(String(s ?? '').trim()).replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------- counting

/** Word count close to Obsidian's: without frontmatter; runs of letters and digits; CJK characters one by one. */
export function countWords(text) {
  let s = String(text ?? '');
  const fm = parseFrontmatter(s);
  if (fm) s = s.slice(fm.bodyStart);
  const m = s.match(/[\p{L}\p{N}\p{M}'’_-]+|[぀-ヿ㐀-鿿가-힯]/gu);
  if (!m) return 0;
  let n = 0;
  for (const w of m) if (/[\p{L}\p{N}]/u.test(w)) n++;
  return n;
}

export function countChars(text) {
  let s = String(text ?? '');
  const fm = parseFrontmatter(s);
  if (fm) s = s.slice(fm.bodyStart);
  return s.replace(/\r?\n/g, '').length;
}

// ---------------------------------------------------------------- fuzzy matching
/**
  * Subsequence score, -1 when it does not match. Higher is better.
  * Runs, word starts and prefixes score extra; long candidates lose a little.
 */
export function fuzzyScore(query, candidate) {
  const q = fold(query).replace(/\s+/g, '');
  const c = fold(candidate);
  if (!q) return 0;
  let score = 0;
  let ci = 0;
  let prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    // greedy: first match wins
    for (let k = ci; k < c.length; k++) {
      if (c[k] === ch) {
        found = k;
        break;
      }
    }
    if (found < 0) return -1;
    const atWord = found === 0 || /[\s/_\-.()[\]]/.test(c[found - 1]);
    score += 1;
    if (found === prev + 1) score += 4;
    if (atWord) score += 3;
    if (found === 0) score += 5;
    prev = found;
    ci = found + 1;
  }
  if (c.startsWith(q)) score += 10;
  if (c.includes(q)) score += 6;
  score -= c.length * 0.02;
  return score;
}

/** items: strings or objects; key(item) → text(s) to search. Returns them sorted by score. */
export function fuzzyFilter(query, items, key = (x) => x, limit = 50) {
  const res = [];
  for (const it of items) {
    const keys = [].concat(key(it)).filter(Boolean);
    let best = -1;
    for (const k of keys) best = Math.max(best, fuzzyScore(query, k));
    if (best >= 0) res.push({ item: it, score: best });
  }
  res.sort((a, b) => b.score - a.score);
  return res.slice(0, limit);
}

// ---------------------------------------------------------------- footnotes

/**
  * Takes `[^id]: text` definitions out of the source. The lines are emptied, so the line count stays.
  * Indented lines that follow belong to the definition. Fenced code is skipped.
 */
export function extractFootnotes(text) {
  const lines = String(text).split('\n');
  const defs = new Map();
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (fence) {
      if (f && f[1][0] === fence[0]) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    const m = /^\[\^([^\]\s]+)\]:\s?(.*)$/.exec(l);
    if (!m) continue;
    const body = [m[2]];
    lines[i] = '';
    while (i + 1 < lines.length && /^(?: {2,}|\t)\S/.test(lines[i + 1])) {
      body.push(lines[i + 1].trim());
      lines[++i] = '';
    }
    if (!defs.has(m[1])) defs.set(m[1], { text: body.join('\n'), line: i });
  }
  return { text: lines.join('\n'), defs };
}

// ---------------------------------------------------------------- indentation

/** Dominant list indent of the document: "\t" or n spaces. */
export function detectIndentUnit(text) {
  const lines = String(text).split('\n', 4000);
  let tabs = 0;
  const spaces = new Map();
  for (const l of lines) {
    const m = /^([ \t]+)(?:[-*+]|\d+[.)])\s/.exec(l);
    if (!m) continue;
    if (m[1].includes('\t')) tabs++;
    else spaces.set(m[1].length, (spaces.get(m[1].length) ?? 0) + 1);
  }
  if (!spaces.size || tabs >= [...spaces.values()].reduce((a, b) => a + b, 0)) return '\t';
  const min = Math.min(...spaces.keys());
  return ' '.repeat(min >= 2 && min <= 4 ? min : 4);
}

// ---------------------------------------------------------------- smallest change

/** Single change range that turns a into b (without the common prefix and suffix), or null. */
export function diffRange(a, b) {
  if (a === b) return null;
  const max = Math.min(a.length, b.length);
  let s = 0;
  while (s < max && a.charCodeAt(s) === b.charCodeAt(s)) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a.charCodeAt(ea - 1) === b.charCodeAt(eb - 1)) {
    ea--;
    eb--;
  }
  return { from: s, to: ea, insert: b.slice(s, eb) };
}
