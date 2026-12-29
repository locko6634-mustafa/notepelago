// Which file a link opens. Used by the interface, the file layer and the browser demo, so that all three agree.
// No DOM and no Node.

export const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
export const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const noMd = (p) => p.replace(/\.md$/i, '');
export const isMd = (p) => /\.md$/i.test(p);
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
