// Which file a link opens, and how links are written again after a file has moved.
// Used by the interface, the file layer and the browser demo, so that all three agree. No DOM and no Node.

const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const noMd = (p) => p.replace(/\.md$/i, '');
const isMd = (p) => /\.md$/i.test(p);
/** Names are compared without letter case; an accent can be stored in two ways, which look the same. */
export const linkKey = (s) => s.normalize('NFC').toLowerCase();
const nameKey = (p) => linkKey(baseOf(noMd(p)));

function joinRelative(dir, target) {
  const parts = dir ? dir.split('/') : [];
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function relativePath(fromDir, to) {
  const a = fromDir ? fromDir.split('/') : [];
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i += 1;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/** The files of a folder, by path and by name. `add` and `remove` keep it up to date. */
export function createLinkIndex(files = []) {
  const byPath = new Map(); // key of the path → path
  const byName = new Map(); // key of the name without .md → Set<path>

  function add(path) {
    byPath.set(linkKey(path), path);
    const k = nameKey(path);
    if (!byName.has(k)) byName.set(k, new Set());
    byName.get(k).add(path);
  }

  function remove(path) {
    if (byPath.get(linkKey(path)) === path) byPath.delete(linkKey(path));
    const set = byName.get(nameKey(path));
    set?.delete(path);
    if (set && !set.size) byName.delete(nameKey(path));
  }

  /** Files whose path is `target` or ends with it. */
  function matches(target) {
    const suffix = `/${linkKey(target)}`;
    return [...byName.get(nameKey(target)) ?? []]
      .filter((p) => `/${linkKey(p)}`.endsWith(suffix) || (isMd(p) && `/${linkKey(noMd(p))}`.endsWith(suffix)));
  }

  const clean = (target) => String(target).trim().replace(/^\/+/, '');

  /** A path from the top of the folder, or from the folder of the note. */
  function direct(target, fromPath = '') {
    const t = clean(target);
    if (!t) return null;
    const exact = (p) => byPath.get(linkKey(`${p}.md`)) ?? byPath.get(linkKey(p)) ?? null;
    return exact(t) ?? exact(joinRelative(dirOf(fromPath), t));
  }

  /** Same rules as Obsidian: a direct path first, then the shortest match by name. */
  function resolve(target, fromPath = '') {
    const t = clean(target);
    if (!t) return null;
    const hit = direct(t, fromPath);
    if (hit) return hit;
    const dir = dirOf(fromPath);
    const list = matches(t);
    if (list.length < 2) return list[0] ?? null;
    return list.find((p) => dirOf(p) === dir)
      ?? list.sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];
  }

  for (const f of files) add(f);
  return { add, remove, direct, resolve, matches, byPath, byName };
}

// ---------------------------------------------------------------- code

const FENCE = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*(`{3,}|~{3,})(.*)$/;
const NEW_BLOCK = /^[ \t>]*(?:#{1,6}[ \t]|[-*+][ \t]|\d{1,9}[.)][ \t]|\|)/;

/** Runs fn on the text outside code blocks and inline code, and joins the result. */
export function mapOutsideCode(text, fn) {
  const lines = text.split(/(?<=\n)/);
  let out = '';
  let prose = '';
  let fence = null; // { mark, quoted }
  let inList = false;
  let afterBlank = true; // indented code cannot interrupt a paragraph
  const flush = () => { out += mapOutsideInlineCode(prose, fn); prose = ''; };
  for (const line of lines) {
    const bare = line.replace(/\r?\n$/, '');
    if (fence && fence.quoted && !/^\s*>/.test(bare)) fence = null; // the quote has ended, and its code too
    if (fence) {
      const end = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(bare)?.[1];
      if (end && end[0] === fence.mark[0] && end.length >= fence.mark.length) fence = null;
      out += line;
      afterBlank = true;
      continue;
    }
    const open = FENCE.exec(bare);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      flush();
      fence = { mark: open[1], quoted: /^\s*>/.test(bare) };
      out += line;
      continue;
    }
    if (!bare.trim()) {
      flush();
      out += line;
      afterBlank = true;
      continue;
    }
    if (/^(?: {0,3}\t| {4})/.test(bare) && afterBlank && !inList) {
      out += line;
      continue;
    }
    if (/^[ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]/.test(bare)) inList = true;
    else if (/^\S/.test(bare) && afterBlank) inList = false;
    if (NEW_BLOCK.test(bare)) flush();
    prose += line;
    afterBlank = false;
  }
  flush();
  return out;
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
const DEFINITION = /^( {0,3}\[[^[\]\n]{1,200}\]:[ \t]*)(<[^<>\n]{1,2000}>|[^\s<]\S{0,2000})/gm;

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
    const next = mapOutsideCode(text, (part) => part
      .replace(WIKI, (whole, inner, rest) => {
        // In a table the bar is written "\|", so the target ends with a backslash.
        const escape = inner.endsWith('\\') ? '\\' : '';
        const target = escape ? inner.slice(0, -1) : inner;
        const hit = target.trim() && moved(target, from);
        return hit ? `[[${wikiAddress(target, hit)}${escape}${rest}]]` : whole;
      })
      .replace(MARKDOWN, (whole, head, address) => head + markdownAddress(address, from))
      .replace(DEFINITION, (whole, head, address) => head + markdownAddress(address, from)));
    return next === text ? null : next;
  };
}
