// window.notepelago for the browser demo: the same interface as the desktop preload, with the notes in memory.
// The map is built by the same js/graph code as in the app and follows every edit.
import { buildGraph } from '../graph/build.js';
import { localDay } from '../graph/markdown.js';
import { getLanguage } from '../i18n/index.js';
import { fold } from '../ui/format.js';
import { basename, dirname, extname, noteName, stripMd } from '../notes/core/util.js';

const SETTINGS_KEY = 'notepelago:demo-settings';
const LAYOUT_KEY = 'notepelago:demo-layout';
const REBUILD_MS = 700;
const TEXT_EXT = new Set(['md', 'txt', 'canvas', 'json']);

const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

async function sha256(text) {
  if (!globalThis.crypto?.subtle) return `${text.length}:${text}`;      // plain http on a local network
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function stored(key) {
  try { return JSON.parse(localStorage.getItem(key)) ?? null; } catch { return null; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is off: lasts until reload */ }
}

/** @param {{ path: string, text: string }[]} samples */
export function createDemoBridge(samples) {
  const files = new Map(samples.map((f) => [f.path, { content: f.text, mtime: Date.now() }]));
  const dirs = new Set();
  const history = new Map();                    // path → [{ id, time, size, content }]
  const listeners = new Set();
  const graphListeners = new Set();
  for (const p of files.keys()) for (let d = dirname(p); d; d = dirname(d)) dirs.add(d);

  const emit = (events) => {
    setTimeout(() => {
      for (const ev of events) for (const fn of [...listeners]) fn(ev);
    }, 150);
  };

  const exists = (p) => files.has(p) || dirs.has(p);
  const ensureDirs = (p) => {
    let d = dirname(p);
    const added = [];
    while (d && !dirs.has(d)) {
      dirs.add(d);
      added.push(d);
      d = dirname(d);
    }
    return added;
  };
  const valid = (p) => typeof p === 'string' && p && !p.startsWith('/') && !p.split('/').some((s) => !s || s === '..' || s.startsWith('.')) && !p.includes('\0');

  const snapshot = (p, force = false, f = files.get(p)) => {
    if (!f) return;
    const list = history.get(p) || [];
    const last = list[list.length - 1];
    if (!force && last && last.content === f.content) return;
    list.push({ id: String(Date.now()) + list.length, time: Date.now(), size: f.content.length, content: f.content });
    while (list.length > 20) list.shift();
    history.set(p, list);
  };

  const linkReplace = (oldPath, newPath) => {
    const updated = [];
    const oldNoExt = stripMd(oldPath);
    const oldName = noteName(oldPath);
    const newName = noteName(newPath);
    const newUnique = [...files.keys()].filter((k) => noteName(k).toLowerCase() === newName.toLowerCase()).length <= 1;
    const repl = newUnique ? newName : stripMd(newPath);
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(!?)\\[\\[(${esc(oldNoExt)}|${esc(oldName)})(\\.md)?([#|][^\\]]*)?\\]\\]`, 'gi');
    for (const [p, f] of files) {
      if (!p.endsWith('.md')) continue;
      const next = f.content.replace(re, (_m, bang, _t, _ext, rest) => `${bang}[[${repl}${rest || ''}]]`);
      if (next !== f.content) {
        snapshot(p);
        files.set(p, { content: next, mtime: Date.now() });
        updated.push(p);
      }
    }
    return updated;
  };

  const vault = {
    async info() {
      return ok({ root: '', name: 'Sample notes', readOnlyGlobs: [] });
    },
    async tree() {
      const entries = [];
      for (const d of dirs) entries.push({ path: d, name: basename(d), type: 'dir', ext: '', size: 0, mtime: 0 });
      for (const [p, f] of files) entries.push({ path: p, name: basename(p), type: 'file', ext: extname(p), size: f.content.length, mtime: f.mtime });
      entries.sort((a, b) => a.path.localeCompare(b.path));
      return ok({ entries });
    },
    async read(p) {
      if (!valid(p)) return fail('forbidden', 'Invalid path');
      const f = files.get(p);
      if (!f) return fail('not-found', 'No such file');
      if (!TEXT_EXT.has(extname(p))) return fail('invalid', 'Not a text file');
      return ok({ content: f.content, sha256: await sha256(f.content), mtime: f.mtime, readOnly: false });
    },
    async write(p, content, expectedSha256, opts = {}) {
      if (!valid(p)) return fail('forbidden', 'Invalid path');
      const f = files.get(p);
      if (expectedSha256 === null && f) return fail('exists', 'File exists');
      if (!f && typeof expectedSha256 === 'string') return fail('not-found', 'No such file');
      if (f && expectedSha256 !== undefined && expectedSha256 !== null && (await sha256(f.content)) !== expectedSha256) {
        return fail('conflict', 'The file has changed', { current: { content: f.content, sha256: await sha256(f.content), mtime: f.mtime } });
      }
      if (f) snapshot(p, opts.snapshot === 'force');
      const added = ensureDirs(p);
      const mtime = Date.now();
      files.set(p, { content: String(content), mtime });
      emit([...added.map((d) => ({ type: 'add', path: d, own: true })), { type: f ? 'change' : 'add', path: p, own: true }]);
      return ok({ sha256: await sha256(String(content)), mtime });
    },
    async create(p, content = '') {
      if (!valid(p)) return fail('invalid', 'Invalid path');
      if (exists(p)) return fail('exists', 'Already exists');
      const added = ensureDirs(p);
      const mtime = Date.now();
      files.set(p, { content: String(content), mtime });
      emit([...added.map((d) => ({ type: 'add', path: d, own: true })), { type: 'add', path: p, own: true }]);
      return ok({ path: p, sha256: await sha256(String(content)), mtime });
    },
    async mkdir(p) {
      if (!valid(p)) return fail('invalid', 'Invalid path');
      if (exists(p)) return fail('exists', 'Already exists');
      const added = ensureDirs(`${p}/x`);
      emit(added.map((d) => ({ type: 'add', path: d, own: true })));
      return ok({ path: p });
    },
    async rename(from, to, { updateLinks = false } = {}) {
      if (!valid(from) || !valid(to)) return fail('invalid', 'Invalid path');
      if (!exists(from)) return fail('not-found', 'Not found');
      if (exists(to) && from.toLowerCase() !== to.toLowerCase()) return fail('exists', 'Already exists');
      if (to.startsWith(`${from}/`)) return fail('invalid', 'A folder cannot move into itself');
      const events = [];
      const moved = [];
      ensureDirs(to).forEach((d) => events.push({ type: 'add', path: d, own: true }));
      if (dirs.has(from)) {
        for (const d of [...dirs]) {
          if (d === from || d.startsWith(`${from}/`)) {
            dirs.delete(d);
            dirs.add(to + d.slice(from.length));
          }
        }
        for (const [p, f] of [...files]) {
          if (p.startsWith(`${from}/`)) {
            files.delete(p);
            files.set(to + p.slice(from.length), f);
            moved.push([p, to + p.slice(from.length)]);
          }
        }
      } else {
        snapshot(from);
        const f = files.get(from);
        files.delete(from);
        files.set(to, { ...f, mtime: Date.now() });
        moved.push([from, to]);
      }
      events.push({ type: 'rename', path: to, from, own: true });
      const updatedFiles = [];
      if (updateLinks) {
        for (const [a, b] of moved) if (a.endsWith('.md')) updatedFiles.push(...linkReplace(a, b));
        updatedFiles.forEach((p) => events.push({ type: 'change', path: p, own: true }));
      }
      emit(events);
      return ok({ path: to, updatedFiles: [...new Set(updatedFiles)] });
    },
    async duplicate(p) {
      const f = files.get(p);
      if (!f) return fail('not-found', 'Not found');
      const ext = extname(p);
      const base = ext ? p.slice(0, -(ext.length + 1)) : p;
      let n = 1;
      let target;
      do {
        target = `${base} ${n}${ext ? `.${ext}` : ''}`;
        n += 1;
      } while (exists(target));
      files.set(target, { content: f.content, mtime: Date.now() });
      emit([{ type: 'add', path: target, own: true }]);
      return ok({ path: target });
    },
    async trash(p) {
      if (!exists(p)) return fail('not-found', 'Not found');
      const events = [];
      if (dirs.has(p)) {
        for (const d of [...dirs]) if (d === p || d.startsWith(`${p}/`)) dirs.delete(d);
        for (const k of [...files.keys()]) if (k.startsWith(`${p}/`)) {
          snapshot(k);
          files.delete(k);
        }
      } else {
        snapshot(p);
        files.delete(p);
      }
      events.push({ type: 'unlink', path: p, own: true });
      emit(events);
      return ok();
    },
    async search(query, { caseSensitive = false, wholeWord = false, regex = false, limit = 200 } = {}) {
      if (!query) return ok({ results: [], truncated: false });
      let re;
      try {
        const src = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        re = new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])` : src, `gu${caseSensitive ? '' : 'i'}`);
      } catch {
        return fail('invalid', 'Invalid regular expression');
      }
      const results = [];
      let total = 0;
      let truncated = false;
      for (const [p, f] of [...files].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (!p.endsWith('.md')) continue;
        const matches = [];
        f.content.split('\n').forEach((line, i) => {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(line)) && matches.length < 50) {
            matches.push({ line: i + 1, col: m.index + 1, length: m[0].length || 1, text: line.slice(0, 300) });
            if (!m[0].length) re.lastIndex += 1;
          }
        });
        if (matches.length) {
          results.push({ path: p, title: noteName(p), matches });
          total += matches.length;
          if (total >= limit) {
            truncated = true;
            break;
          }
        }
      }
      return ok({ results, truncated });
    },
    async find(query) {
      const words = fold(query).split(/\s+/).filter(Boolean);
      if (!words.length) return fail('invalid', 'Empty search text');
      const results = [];
      for (const [path, f] of files) {
        if (!path.endsWith('.md') || !words.every((w) => fold(f.content).includes(w))) continue;
        const lines = f.content.split('\n');
        const line = lines.findIndex((l) => fold(l).includes(words[0]));
        results.push({ path, line: line + 1, text: (lines[line] ?? '').trim() });
      }
      return ok({ results, truncated: false });
    },
    async keep(p, content) {
      snapshot(p, true, { content: String(content) });
      return ok();
    },
    async history(p) {
      return ok({ versions: (history.get(p) || []).map(({ id, time, size }) => ({ id, time, size })).reverse() });
    },
    async readVersion(p, id) {
      const v = (history.get(p) || []).find((x) => x.id === id);
      return v ? ok({ content: v.content }) : fail('not-found', 'No such version');
    },
    async showInFolder() {
      return ok();
    },
    fileUrl(p) {
      return `vault/${p.split('/').map(encodeURIComponent).join('/')}`;
    },
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  let graph = null;
  const buildNow = () => {
    graph = buildGraph({
      files: [...files].filter(([p]) => p.endsWith('.md')).map(([path, f]) => ({ path, text: f.content, modified: localDay(new Date(f.mtime)) })),
      vault: 'Sample notes', previous: graph, language: getLanguage(),
    });
    for (const fn of graphListeners) fn();
  };
  let timer = 0;
  listeners.add(() => {
    clearTimeout(timer);
    timer = setTimeout(buildNow, REBUILD_MS);
  });

  let settings = stored(SETTINGS_KEY) ?? {};
  return {
    demo: true,
    vault,
    rebuild: async () => { buildNow(); return ok(); },
    openExternal: async (url) => {
      if (!/^(https?|mailto):/i.test(url)) return false;
      window.open(url, '_blank', 'noopener,noreferrer');
      return true;
    },
    settings: {
      get: async () => ok(structuredClone(settings)),
      async set(patch) {
        settings = Object.fromEntries(Object.entries({ ...settings, ...patch }).filter(([, v]) => v !== null));
        store(SETTINGS_KEY, settings);
        return ok(structuredClone(settings));
      },
    },
    layout: {
      get: async () => ok({ layout: stored(LAYOUT_KEY)?.[getLanguage()] ?? null }),
      async set(layout) {
        store(LAYOUT_KEY, { ...stored(LAYOUT_KEY), [getLanguage()]: layout });
        return ok();
      },
    },
    graph: {
      async read() {
        if (!graph) buildNow();
        return graph;
      },
      onUpdated(cb) {
        graphListeners.add(cb);
        return () => graphListeners.delete(cb);
      },
    },
  };
}
