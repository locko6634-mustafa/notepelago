// Writes the links of notes again after files have moved. Loaded only when something is renamed or moved.
import { MarkdownIt } from '../../vendor/md.js';
import { baseOf, createLinkIndex, dirOf, isMd, linkKey, noMd } from './links.js';

function relativePath(fromDir, to) {
  const a = fromDir ? fromDir.split('/') : [];
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i += 1;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

// ---------------------------------------------------------------- code

const md = new MarkdownIt({ html: true });

/** Runs fn on the text outside code blocks and inline code, and joins the result. */
export function mapOutsideCode(text, fn) {
  // The Markdown parser says which lines are code and where a paragraph, heading or table row begins and ends.
  // Properties at the top are not Markdown and hold no code.
  const top = /^\ufeff?(?:---[ \t]*\r?\n(?:[^\n]*\n){0,400}?(?:---|\.\.\.)[ \t]*(?:\r?\n|$))?/.exec(text)[0];
  const body = text.slice(top.length);
  const lines = body.split(/(?<=\r\n|\r(?!\n)|\n)/);
  const tokens = [];
  md.block.parse(body.replace(/\r\n?/g, '\n').replaceAll('\0', '\ufffd'), md, {}, tokens);
  const code = new Set();
  const edges = new Set();
  for (const { type, map } of tokens) {
    if (type === 'fence' || (type === 'code_block' && !inFootnote(lines, map[0]))) for (let i = map[0]; i < map[1]; i += 1) code.add(i);
    else if (map) edges.add(map[0]).add(map[1]);
  }
  let out = top && fn(top);
  let prose = '';
  const flush = () => { out += mapOutsideInlineCode(prose, fn); prose = ''; };
  lines.forEach((line, i) => {
    if (edges.has(i) || code.has(i)) flush();
    if (code.has(i)) out += line; else prose += line;
  });
  flush();
  return out;
}

/** Later paragraphs of a footnote are indented by four spaces, which is code everywhere else. */
function inFootnote(lines, at) {
  let i = at - 1;
  while (i >= 0 && /^(?:\s|$)/.test(lines[i])) i -= 1;
  return i >= 0 && /^\[\^[^\]]+\]:/.test(lines[i]);
}

/** Inline code can run over several lines of one paragraph. A run of ` without a partner is ordinary text. */
function mapOutsideInlineCode(text, fn) {
  if (!text) return '';
  const runs = [...text.matchAll(/`+/g)];
  const last = new Map(runs.map((r, i) => [r[0].length, i]));
  let out = '';
  let start = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const size = runs[i][0].length;
    if (last.get(size) === i) continue;
    let j = i + 1;
    while (runs[j][0].length !== size) j += 1;
    const end = runs[j].index + size;
    out += fn(text.slice(start, runs[i].index)) + text.slice(runs[i].index, end);
    start = end;
    i = j;
  }
  return out + fn(text.slice(start));
}

// ---------------------------------------------------------------- rewriting

const WIKI = /\[\[([^[\]|#\n]{1,1000})((?:#[^\]|\n]{0,1000})?(?:\|[^\]\n]{0,1000})?)\]\]/g;
const MARKDOWN = /(\]\([ \t]*)(<[^<>\n]{1,2000}>|(?:[^()\s<]|\([^()\s]{0,200}\)){1,2000})(?=[ \t)])/g;
// "[name]: address", alone on its line. "[^1]:" is a footnote, and text may follow a name in brackets too.
const DEFINITION = /^( {0,3}\[(?!\^)[^[\]\n]{1,200}\]:[ \t]*)(<[^<>\n]{1,2000}>|[^\s<]*[./]\S*)(?=(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\r?$)/gm;

/**
 * Links of a note after files have moved. A link is changed only when it would open another file than before,
 * or none, so a note that moves keeps its own links too.
 * @param {string[]} files every file before the move
 * @param {Map<string, string>} moves old path → new path
 * @returns {(text: string, fromPath: string) => string | null} null when nothing changes; fromPath is the old path
 */
export function createLinkRewriter(files, moves) {
  const before = createLinkIndex(files);
  const after = createLinkIndex(files.map((f) => moves.get(f) ?? f));

  /** The new address for a link, or null when the old one still works. */
  function moved(target, from, markdown = false) {
    const old = before.resolve(target, from);
    if (!old) return null;
    const now = moves.get(old) ?? old;
    const here = moves.get(from) ?? from;
    // Other programs only know the path in a Markdown link, so finding the note by its name is not enough there.
    const how = markdown && before.direct(target, from) ? 'direct' : 'resolve';
    if (after[how](target, here) === now) {
      const [a, b] = [baseOf(noMd(target.trim())), baseOf(noMd(now))];
      if (now === old || a === b || linkKey(a) !== linkKey(b)) return null; // otherwise only the letter case has changed
    }
    return { old, now, here };
  }

  function wikiAddress(target, { old, now, here }) {
    const t = target.trim();
    const cut = (p) => (isMd(p) && !isMd(t) ? noMd(p) : p);
    const full = cut(now);
    if (/^\.\.?\//.test(t)) {
      const near = cut(relativePath(dirOf(here), now));
      return after.resolve(near, here) === now ? near : full;
    }
    const size = t.replace(/^\/+/, '').split('/').length;
    if (size > 1 && size >= cut(old).split('/').length) return full;
    const tail = full.split('/').slice(-size).join('/');
    return after.matches(tail).length === 1 && after.resolve(tail, here) === now ? tail : full;
  }

  function markdownAddress(address, from) {
    const angled = address.startsWith('<');
    const raw = angled ? address.slice(1, -1) : address;
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(raw)) return address;
    const [, file, rest] = /^([^#?]*)(.*)$/s.exec(raw);
    let target;
    try { target = decodeURIComponent(file); } catch { return address; }
    const hit = target && moved(target, from, true);
    if (!hit) return address;
    const { old, now, here } = hit;
    const cut = (p) => (isMd(p) && !isMd(target) ? noMd(p) : p);
    let next = relativePath(dirOf(here), now);
    const fromTop = target.includes('/') && linkKey(cut(old)) === linkKey(target.replace(/^\/+/, ''));
    if (fromTop && dirOf(from)) next = target.startsWith('/') ? `/${now}` : now;
    else if (target.startsWith('./') && !next.startsWith('.')) next = `./${next}`;
    if (after.resolve(cut(next), here) !== now) next = now;
    next = cut(next);
    const safe = angled ? next : next.replace(/[%\s()<>#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
    return angled ? `<${safe}${rest}>` : safe + rest;
  }

  return (text, from) => {
    if (!text.includes('[')) return null;
    const change = (part) => part
      .replace(WIKI, (whole, inner, rest) => {
        // In a table the bar is written "\|", so the target ends with a backslash.
        const escape = inner.endsWith('\\') ? '\\' : '';
        const target = escape ? inner.slice(0, -1) : inner;
        const hit = target.trim() && moved(target, from);
        return hit ? `[[${wikiAddress(target, hit)}${escape}${rest}]]` : whole;
      })
      .replace(MARKDOWN, (whole, head, address) => head + markdownAddress(address, from))
      .replace(DEFINITION, (whole, head, address) => head + markdownAddress(address, from));
    // Most notes have nothing to change, code or not, and need not be parsed.
    if (change(text) === text) return null;
    const next = mapOutsideCode(text, change);
    return next === text ? null : next;
  };
}
