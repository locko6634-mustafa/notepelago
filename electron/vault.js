'use strict';
// Vault file layer, independent of Electron so it can be unit tested.
// Every path is a POSIX path relative to the vault root. Every operation returns
// { ok:true, ... } or { ok:false, code, message } and never throws.

const { isUtf8 } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const MAX_READ = 5 * 1024 * 1024;
const TEXT_EXT = new Set(['md', 'markdown', 'txt', 'canvas', 'json', 'py', 'sh', 'js', 'mjs', 'cjs', 'ts',
  'css', 'html', 'htm', 'xml', 'yml', 'yaml', 'toml', 'ini', 'csv', 'tsv', 'desktop', 'log', 'sql', 'svg', 'env.example']);
// Served to the renderer. No type that can carry script, except svg (the protocol handler sends headers that disable it).
const MEDIA_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico',
  'mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'webm', 'mp4']);
const SEARCH_EXT = new Set(['md', 'txt']);
const SNAP_MIN_GAP = 5 * 60 * 1000;
const SNAP_KEEP = 50;
const SNAP_MAX_AGE = 30 * 24 * 3600 * 1000;
const OWN_TTL = 3000;
const REGEX_TIMEOUT_MS = 10000;
const BATCH_MS = 150;
// link() failures that mean "no hard links here" (exFAT, FAT32, some network drives). Windows reports exFAT as EISDIR.
const NO_LINK = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EISDIR', 'EINVAL', 'UNKNOWN']);

class VaultError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new VaultError(code, message); };

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const extOf = (p) => { const b = path.posix.basename(p); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i + 1).toLowerCase() : ''; };
const noMd = (p) => (p.toLowerCase().endsWith('.md') ? p.slice(0, -3) : p);

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; }
    else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Calls fn for every item, 16 at a time, in order of start; pauses so that other calls are answered. fn → false ends it. */
async function eachFile(items, fn) {
  let i = 0;
  let lastYield = Date.now();
  let stop = false;
  await Promise.all(Array.from({ length: Math.min(16, items.length) }, async () => {
    while (i < items.length && !stop) {
      const at = i++;
      if (Date.now() - lastYield > 30) { await new Promise((r) => setImmediate(r)); lastYield = Date.now(); }
      if (await fn(items[at], at) === false) stop = true;
    }
  }));
}

/** Folds case and accents like the search box of the map does; the length can change. */
const foldText = (s) => s.toLowerCase().replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Case folding that keeps the length, so positions match the original text.
// The Turkish letters İ/I/ı/i all become 'i': "İstanbul" matches "istanbul", "ILIK" matches "ılık".
function foldCase(s) {
  let out = '';
  for (const ch of s) {
    if (ch === 'İ' || ch === 'I' || ch === 'ı') out += 'i';
    else {
      const l = ch.toLowerCase();
      out += l.length === ch.length ? l : ch;
    }
  }
  return out;
}

/**
 * opts: root, recoveryDir, trash(absPath) → Promise, readOnly: string[] (globs relative to the root),
 * now() and hooks (error injection for tests).
 */
function createVault(opts) {
  const root = path.resolve(opts.root);
  // Native, like fsp.realpath below: the JS version keeps the given letter case and mapped drive letters.
  const realRoot = fs.realpathSync.native(root);
  const realPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;   // a drive root already ends with one
  const recoveryDir = path.resolve(opts.recoveryDir);
  const trashImpl = opts.trash;
  const hooks = opts.hooks || {};
  const { link = fsp.link, readFile = fsp.readFile, readdir = fsp.readdir, stat = fsp.stat } = hooks;
  const lastWritten = new Map();                      // rel -> sha256 the app last wrote to this file
  const now = opts.now || (() => Date.now());
  const readOnlyGlobs = [...(opts.readOnly || [])];
  const roRegex = readOnlyGlobs.map(globToRegex);
  const roPrefixes = readOnlyGlobs.filter((g) => g.endsWith('/**')).map((g) => g.slice(0, -3));
  const own = new Map();                              // rel -> time of our own last operation
  const quiet = new Map();                            // rel -> our 'rename' event covers it; suppress raw events
  const listeners = new Set();
  let watcher = null;
  let known = null;                                   // watched paths, tells add from change
  let pending = new Map();
  let batchTimer = null;

  // ------------------------------------------------------------ path safety
  function clean(rel, { allowRoot = false } = {}) {
    if (typeof rel !== 'string') fail('invalid', 'Path must be a string');
    if (rel.includes('\0')) fail('forbidden', 'NUL character in path');
    if (rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:/.test(rel)) fail('forbidden', 'Absolute path');
    const raw = rel.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
    if (raw.includes('..')) fail('forbidden', 'Path leaves its folder (..)');
    if (raw.some((p) => p.startsWith('.'))) fail('forbidden', 'Hidden path segment');
    // "note:x.md" would write into a hidden stream of the file "note"
    if (process.platform === 'win32' && raw.some((p) => p.includes(':'))) fail('invalid', 'Colon in a file name');
    if (raw.includes('node_modules')) fail('forbidden', 'node_modules');
    if (!raw.length && !allowRoot) fail('invalid', 'Empty path');
    return raw.join('/');
  }

  function inside(real) {
    return real === realRoot || real.startsWith(realPrefix);
  }

  // The real path of the deepest existing ancestor (or the path itself) must be inside the root.
  async function resolve(rel, o) {
    const r = clean(rel, o);
    const abs = path.join(root, ...r.split('/'));
    let probe = abs;
    for (;;) {
      try {
        const real = await fsp.realpath(probe);
        if (!inside(real)) fail('forbidden', 'Link points outside the vault');
        break;
      } catch (err) {
        if (err instanceof VaultError) throw err;
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
        const up = path.dirname(probe);
        if (up === probe || !up.startsWith(root)) fail('forbidden', 'Outside the vault');
        probe = up;
      }
    }
    return { rel: r, abs };
  }

  const isReadOnly = (rel) => roRegex.some((re) => re.test(rel));

  async function assertWritable(rel, abs) {
    if (isReadOnly(rel)) fail('read-only', `Read-only: ${rel}`);
    // Folder: does it hold a read-only area or file?
    const st = await lstatOrNull(abs);
    if (st && st.isDirectory()) {
      if (!rel || roPrefixes.some((p) => p === rel || p.startsWith(rel + '/'))) {
        fail('read-only', `Contains read-only content: ${rel || '/'}`);
      }
      for (const f of await walk(abs, rel)) {
        if (f.type === 'file' && isReadOnly(f.path)) fail('read-only', `Contains read-only content: ${f.path}`);
      }
    }
  }

  async function lstatOrNull(abs) {
    try { return await fsp.lstat(abs); } catch { return null; }
  }

  const canWrite = (abs) => fsp.access(abs, fs.constants.W_OK).then(() => true, () => false);

  // File system permission: is the file (if any) writable, and its folder too (or nearest existing ancestor), as atomic writes need?
  async function fsWritable(abs) {
    const st = await lstatOrNull(abs);
    if (st && !(await canWrite(abs))) return false;
    let dir = path.dirname(abs);
    while (!(await lstatOrNull(dir))) {
      const up = path.dirname(dir);
      if (up === dir) return false;
      dir = up;
    }
    return canWrite(dir);
  }

  function errCode(err) {
    if (err instanceof VaultError) return err.code;
    if (err && (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS')) return 'read-only';
    if (err && err.code === 'ENOENT') return 'not-found';
    return 'io';
  }

  // ------------------------------------------------------------ walking
  // Unreadable folders are skipped. Symbolic links are not followed.
  async function walk(absDir, relDir, out = []) {
    let list;
    try { list = await readdir(absDir, { withFileTypes: true }); } catch { return out; }
    for (const d of list) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const rel = relDir ? `${relDir}/${d.name}` : d.name;
      const abs = path.join(absDir, d.name);
      let kind = d;
      if (d.isSymbolicLink()) {
        // Windows lists every reparse point as a link, OneDrive placeholders included; lstat tells them apart.
        kind = await lstatOrNull(abs);
        if (!kind) continue;
      }
      if (kind.isDirectory()) {
        out.push({ path: rel, type: 'dir', abs });
        await walk(abs, rel, out);
      } else if (kind.isFile()) {
        out.push({ path: rel, type: 'file', abs });
      }
    }
    return out;
  }

  // ------------------------------------------------------------ writing
  function markOwn(rel) { own.set(rel, now()); }
  /** Nothing was written, so what happens to the file now is the other program's doing. */
  const notOwn = (rel) => (err) => { own.delete(rel); throw err; };

  // Exclusive create without hard links. Not atomic, but 'wx' never touches an existing file.
  async function writeNew(abs, data) {
    const fh = await fsp.open(abs, 'wx', 0o644);
    try {
      await (hooks.writeNew || ((h, d) => h.writeFile(d)))(fh, data);
      await fh.sync();
      await fh.close();
    } catch (err) {
      await fh.close().catch(() => {});
      await fsp.unlink(abs).catch(() => {});  // our own half-written file
      throw err;
    }
  }

  const changed = (cur, mtimeMs) => Object.assign(new VaultError('conflict', 'File changed on disk'), {
    extra: { current: { content: cur.toString('utf8'), sha256: sha256(cur), mtime: Math.round(mtimeMs) } },
  });

  /** expected: the bytes this write was decided on. Another program may have saved while the new file was being prepared. */
  async function atomicWrite(abs, data, { exclusive = false, expected = null } = {}) {
    const dir = path.dirname(abs);
    const tmp = path.join(dir, `.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const fh = await fsp.open(tmp, 'wx', 0o644);
    try {
      try {
        await (hooks.writeTemp || ((h, d) => h.writeFile(d)))(fh, data);
        await fh.sync();
      } finally {
        await fh.close();
      }
      if (exclusive) {
        try {
          await link(tmp, abs);               // EEXIST if the target exists: never overwrites
        } catch (err) {
          if (!NO_LINK.has(err.code)) throw err;
          await writeNew(abs, data);
        }
        await fsp.unlink(tmp);
      } else {
        const st = await lstatOrNull(abs);
        if (st) await fsp.chmod(tmp, st.mode & 0o7777).catch(() => {});
        if (expected) {                       // last step before the replace, to leave no time in between
          const cur = await fsp.readFile(abs);
          if (!cur.equals(expected)) throw changed(cur, (await fsp.stat(abs)).mtimeMs);
        }
        await (hooks.replace || fsp.rename)(tmp, abs);
      }
    } catch (err) {
      await fsp.unlink(tmp).catch(() => {});
      if (err.code === 'EEXIST') fail('exists', 'File already exists');
      throw err;
    }
  }

  // ------------------------------------------------------------ recovery
  const snapDir = (rel) => path.join(recoveryDir, sha256(Buffer.from(rel)).slice(0, 24));

  async function listSnaps(rel) {
    let names = [];
    try { names = await fsp.readdir(snapDir(rel)); } catch { return []; }
    return names.filter((n) => /^\d+(-\d+)?\.md$/.test(n)).map((n) => n.slice(0, -3))
      .sort((a, b) => parseFloat(a.replace('-', '.')) - parseFloat(b.replace('-', '.')));
  }

  async function snapshot(rel, abs, { force = false } = {}) {
    let buf;
    try { buf = await fsp.readFile(abs); } catch { return null; }
    return keepBytes(rel, buf, force);
  }

  async function keepBytes(rel, buf, force) {
    const dir = snapDir(rel);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'path.txt'), rel);
    const ids = await listSnaps(rel);
    const last = ids[ids.length - 1];
    if (last) {
      const lastTime = parseInt(last, 10);
      const lastBuf = await fsp.readFile(path.join(dir, `${last}.md`)).catch(() => null);
      if (lastBuf && lastBuf.equals(buf)) return last;                       // same content already kept
      if (!force && now() - lastTime < SNAP_MIN_GAP) return null;           // one version per 5 minutes
    }
    let id = String(now());
    for (let i = 1; ids.includes(id); i++) id = `${now()}-${i}`;
    await fsp.writeFile(path.join(dir, `${id}.md`), buf);
    // prune: older than SNAP_MAX_AGE or beyond SNAP_KEEP
    const all = [...ids, id];
    const cutoff = now() - SNAP_MAX_AGE;
    const drop = all.filter((x, i) => parseInt(x, 10) < cutoff || i < all.length - SNAP_KEEP);
    for (const x of drop) if (x !== id) await fsp.unlink(path.join(dir, `${x}.md`)).catch(() => {});
    return id;
  }

  const peaks = new Map();                            // rel -> longest content since a version was last kept for it
  /** Versions are 5 minutes apart. When much of a text goes away, its longest and its last form are kept as well. */
  async function keepPeak(rel, cur, next) {
    const known = peaks.get(rel);
    const peak = known && known.length >= cur.length ? known : cur;
    peaks.delete(rel);
    if (next.length < peak.length * 0.7) {
      await keepBytes(rel, peak, true);
      if (cur.length > next.length) await keepBytes(rel, cur, true);
      return;
    }
    peaks.set(rel, peak);
    if (peaks.size > 20) peaks.delete(peaks.keys().next().value);
  }

  // Rename or move: versions follow the file, so history(newPath) also lists the old ones.
  async function moveSnaps(oldRel, newRel) {
    const src = snapDir(oldRel);
    const names = await fsp.readdir(src).catch(() => null);
    if (!names) return;
    const dst = snapDir(newRel);
    await fsp.mkdir(dst, { recursive: true });
    const have = new Set(await fsp.readdir(dst).catch(() => []));
    for (const n of names) {
      if (!/^\d+(-\d+)?\.md$/.test(n)) continue;
      let target = n;
      for (let i = 1; have.has(target); i++) target = `${n.slice(0, -3).split('-')[0]}-${i}.md`;
      await fsp.rename(path.join(src, n), path.join(dst, target));
      have.add(target);
    }
    await fsp.writeFile(path.join(dst, 'path.txt'), newRel);
    await fsp.rm(src, { recursive: true, force: true });
  }

  async function snapshotTree(rel, abs) {
    const st = await lstatOrNull(abs);
    if (!st) return;
    if (st.isFile()) { if (TEXT_EXT.has(extOf(rel))) await snapshot(rel, abs, { force: true }); return; }
    for (const f of await walk(abs, rel)) {
      if (f.type === 'file' && TEXT_EXT.has(extOf(f.path))) await snapshot(f.path, f.abs, { force: true });
    }
  }

  // ------------------------------------------------------------ operations
  async function info() {
    return { root, name: path.basename(root) || root, readOnlyGlobs: [...readOnlyGlobs] };
  }

  async function tree() {
    const items = await walk(root, '');
    const entries = [];
    await eachFile(items, async (it) => {
      const st = await stat(it.abs).catch(() => null);
      if (!st) return;
      entries.push({
        path: it.path, name: path.posix.basename(it.path), type: it.type,
        ext: it.type === 'file' ? extOf(it.path) : '', size: it.type === 'file' ? st.size : 0,
        mtime: Math.round(st.mtimeMs),
      });
    });
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { entries };
  }

  async function read(rel) {
    const p = await resolve(rel);
    const st = await lstatOrNull(p.abs);
    if (!st) fail('not-found', `Not found: ${p.rel}`);
    if (st.isSymbolicLink()) {
      const real = await fsp.realpath(p.abs).catch(() => null);
      if (!real || !inside(real)) fail('forbidden', 'Link points outside the vault');
    }
    const s2 = await fsp.stat(p.abs);
    if (!s2.isFile()) fail('invalid', 'Not a file');
    if (!TEXT_EXT.has(extOf(p.rel))) fail('invalid', 'Not a text file');
    if (s2.size > MAX_READ) fail('invalid', 'File is over the 5 MB limit');
    const buf = await readFile(p.abs);
    const utf8 = isUtf8(buf);
    const readOnly = !utf8 || isReadOnly(p.rel) || !(await fsWritable(p.abs));
    return { content: buf.toString('utf8'), sha256: sha256(buf), mtime: Math.round(s2.mtimeMs), readOnly, ...(utf8 ? {} : { encoding: 'unknown' }) };
  }

  const writing = new Map();                          // rel -> last write in the queue
  /** One write at a time per file, so that two writes with the same expected hash cannot both succeed. */
  const write = (rel, ...args) => inTurn(rel, () => writeNow(rel, ...args));

  async function inTurn(rel, fn) {
    const key = String(rel).toLowerCase();
    const before = writing.get(key);
    const mine = (async () => {
      await before?.catch(() => {});
      return fn();
    })();
    writing.set(key, mine);
    try {
      return await mine;
    } finally {
      if (writing.get(key) === mine) writing.delete(key);
    }
  }

  async function writeNow(rel, content, expectedSha256, wopts = {}) {
    const forceSnap = !!wopts && wopts.snapshot === 'force';
    if (typeof content !== 'string') fail('invalid', 'Content must be a string');
    if (expectedSha256 !== null && typeof expectedSha256 !== 'string') fail('invalid', 'expectedSha256 must be a string or null');
    const p = await resolve(rel);
    if (!TEXT_EXT.has(extOf(p.rel))) fail('invalid', 'Not a text file');
    await assertWritable(p.rel, p.abs);
    if (!(await fsWritable(p.abs))) fail('read-only', `No write permission: ${p.rel}`);
    const data = Buffer.from(content, 'utf8');
    if (expectedSha256 === null) {
      const parts = p.rel.split('/');
      for (let i = 1; i < parts.length; i++) markOwn(parts.slice(0, i).join('/'));   // parent folders about to be created
      await fsp.mkdir(path.dirname(p.abs), { recursive: true });
      markOwn(p.rel);
      await atomicWrite(p.abs, data, { exclusive: true });
    } else {
      const st = await lstatOrNull(p.abs);
      if (!st) fail('not-found', `Not found: ${p.rel}`);
      if (!st.isFile()) fail('invalid', 'Not a file');
      const cur = await fsp.readFile(p.abs);
      const curSha = sha256(cur);
      if (curSha !== expectedSha256) throw changed(cur, st.mtimeMs);
      if (!isUtf8(cur)) fail('read-only', `Not UTF-8: ${p.rel}`);
      if (cur.equals(data)) return { sha256: curSha, mtime: Math.round(st.mtimeMs) };
      // Force a version when asked to, or when another program wrote the content now on disk.
      const external = lastWritten.get(p.rel) !== curSha;
      await snapshot(p.rel, p.abs, { force: forceSnap || external });
      await keepPeak(p.rel, cur, data);
      markOwn(p.rel);
      await atomicWrite(p.abs, data, { expected: cur }).catch(notOwn(p.rel));
    }
    const sha = sha256(data);
    lastWritten.set(p.rel, sha);
    const st = await fsp.stat(p.abs);
    return { sha256: sha, mtime: Math.round(st.mtimeMs) };
  }

  async function create(rel, content = '') {
    if (content == null) content = '';
    const r = await write(rel, content, null);
    return { path: clean(rel), ...r };
  }

  async function mkdir(rel) {
    const p = await resolve(rel);
    await assertWritable(p.rel, p.abs);
    if (await lstatOrNull(p.abs)) fail('exists', 'Already exists');
    if (!(await fsWritable(p.abs))) fail('read-only', `No write permission: ${p.rel}`);
    markOwn(p.rel);
    await fsp.mkdir(p.abs, { recursive: true });
    return { path: p.rel };
  }

  // True for a case-only rename on a case-insensitive disk. Windows file ids need bigint to compare exactly.
  async function sameFile(a, b) {
    const key = (rel) => rel.normalize('NFC').toLowerCase();
    if (key(a.rel) !== key(b.rel)) return false;
    const [x, y] = await Promise.all([a, b].map((p) => fsp.lstat(p.abs, { bigint: true })));
    return x.ino === y.ino && x.dev === y.dev;
  }

  /** updateLinks: write links again that would open another note. dryRun: only report which notes that would change. */
  async function rename(fromRel, toRel, { updateLinks = false, dryRun = false } = {}) {
    const a = await resolve(fromRel);
    const b = await resolve(toRel);
    const st = await lstatOrNull(a.abs);
    if (!st || st.isSymbolicLink()) fail('not-found', `Not found: ${a.rel}`);
    if (a.rel === b.rel) return { path: b.rel, updatedFiles: [] };
    if (b.rel.toLowerCase().startsWith(a.rel.toLowerCase() + '/')) fail('invalid', 'A folder cannot move into itself');
    await assertWritable(a.rel, a.abs);
    if (isReadOnly(b.rel)) fail('read-only', `Read-only target: ${b.rel}`);
    // The target must not exist, unless it is the same file under another letter case.
    const assertFree = async () => { if ((await lstatOrNull(b.abs)) && !(await sameFile(a, b))) fail('exists', 'Target already exists'); };
    await assertFree();

    const before = (await walk(root, '')).filter((f) => f.type === 'file').map((f) => f.path);
    const moves = new Map();
    if (st.isDirectory()) {
      for (const f of before) if (f.startsWith(a.rel + '/')) moves.set(f, b.rel + f.slice(a.rel.length));
    } else {
      moves.set(a.rel, b.rel);
    }

    // Check first, change nothing: is the move allowed, and is every file to update writable?
    const blocked = [];
    if (!(await canWrite(path.dirname(a.abs))) || !(await fsWritable(b.abs))) blocked.push(a.rel);
    const plan = [];                 // [oldF, curAfterMove]
    const skippedFiles = [];         // read-only by rule, or not UTF-8: left alone
    const rewrite = updateLinks || dryRun ? require('../js/graph/link-rewrite.js').createLinkRewriter(before, moves) : null;
    if (rewrite) {
      await eachFile(before.filter((f) => f.toLowerCase().endsWith('.md')), async (oldF) => {
        const abs = path.join(root, ...oldF.split('/'));
        let buf;
        try { buf = await fsp.readFile(abs); } catch { return; }
        if (buf.length > MAX_READ) return;
        const text = buf.toString('utf8');
        if (rewrite(text, oldF) === null) return;
        const cur = moves.get(oldF) || oldF;
        if (!isUtf8(buf)) { skippedFiles.push({ path: cur, code: 'encoding' }); return; }
        if (isReadOnly(oldF) || isReadOnly(cur)) { skippedFiles.push({ path: cur, code: 'read-only' }); return; }
        if (!(await fsWritable(abs))) { blocked.push(oldF); return; }
        plan.push([oldF, cur]);
      });
      plan.sort(([a], [b]) => (a < b ? -1 : 1));
    }
    if (dryRun) return { path: b.rel, linkedFiles: [...plan.map(([, cur]) => cur), ...blocked.filter((f) => f !== a.rel)], skippedFiles };
    if (blocked.length) {
      throw Object.assign(new VaultError('read-only', `Not writable: ${blocked.join(', ')}`), { extra: { blocked } });
    }

    await snapshotTree(a.rel, a.abs);
    await fsp.mkdir(path.dirname(b.abs), { recursive: true });
    for (const x of [a.rel, b.rel, ...moves.keys(), ...moves.values()]) { markOwn(x); quiet.set(x, now()); }
    if (hooks.beforeMove) await hooks.beforeMove();
    await assertFree();              // reading the notes took a while, and a rename would replace a file that is new here
    await fsp.rename(a.abs, b.abs);

    // The move is done: errors no longer stop the operation.
    for (const [o, n] of moves) {
      await moveSnaps(o, n).catch(() => {});
      if (lastWritten.has(o)) { lastWritten.set(n, lastWritten.get(o)); lastWritten.delete(o); }
    }
    if (known) {
      for (const [o, n] of moves) { known.delete(o); known.add(n); }
    }
    const updatedFiles = [];
    const failedFiles = [];
    for (const [oldF, cur] of plan) {
      try {
        const update = () => inTurn(cur, async () => {     // a save of the same note waits, and then sees that the file has changed
          const abs = path.join(root, ...cur.split('/'));
          const buf = await fsp.readFile(abs);
          const next = rewrite(buf.toString('utf8'), oldF);
          if (next === null) return;
          if (hooks.beforeLinkWrite) await hooks.beforeLinkWrite(cur);
          await snapshot(cur, abs, { force: true });
          markOwn(cur);
          const data = Buffer.from(next, 'utf8');
          await atomicWrite(abs, data, { expected: buf }).catch(notOwn(cur));
          lastWritten.set(cur, sha256(data));
          updatedFiles.push(cur);
        });
        // Changed by another program just now: once more, with the new text.
        await update().catch((err) => { if (errCode(err) !== 'conflict') throw err; return update(); });
      } catch (err) {
        failedFiles.push({ path: cur, code: errCode(err) });
      }
    }
    emit({ type: 'rename', path: b.rel, from: a.rel, own: true });
    return { path: b.rel, updatedFiles, failedFiles, skippedFiles };
  }

  async function duplicate(rel) {
    const p = await resolve(rel);
    const st = await lstatOrNull(p.abs);
    if (!st || !(st.isFile() || st.isDirectory())) fail('not-found', `Not found: ${p.rel}`);
    const dir = path.posix.dirname(p.rel) === '.' ? '' : path.posix.dirname(p.rel);
    const ext = st.isFile() && extOf(p.rel) ? '.' + path.posix.basename(p.rel).split('.').pop() : '';
    const stem = path.posix.basename(p.rel, ext);
    let dest = null;
    for (let i = 1; i < 1000; i++) {
      const cand = `${dir ? dir + '/' : ''}${stem} ${i}${ext}`;
      if (!(await lstatOrNull(path.join(root, ...cand.split('/'))))) { dest = cand; break; }
    }
    if (!dest) fail('io', 'No free name found');
    if (isReadOnly(dest)) fail('read-only', `Read-only target: ${dest}`);
    const absDest = path.join(root, ...dest.split('/'));
    markOwn(dest);
    if (st.isFile()) await atomicWrite(absDest, await fsp.readFile(p.abs), { exclusive: true });
    else await fsp.cp(p.abs, absDest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    return { path: dest };
  }

  async function trash(rel) {
    const p = await resolve(rel);
    const st = await lstatOrNull(p.abs);
    if (!st) fail('not-found', `Not found: ${p.rel}`);
    await assertWritable(p.rel, p.abs);
    if (!(await canWrite(path.dirname(p.abs)))) fail('read-only', `No write permission: ${p.rel}`);
    if (typeof trashImpl !== 'function') fail('io', 'Trash is not available');
    await snapshotTree(p.rel, p.abs);
    markOwn(p.rel);
    try {
      await trashImpl(p.abs);
    } catch (err) {
      fail('io', `Could not move to trash: ${err.message}`);
    }
    if (await lstatOrNull(p.abs)) fail('io', 'File is still there after moving it to trash');
    return {};
  }

  async function search(query, o = {}) {
    const { caseSensitive = false, wholeWord = false, regex = false } = o || {};
    const limit = Math.max(1, Math.min(2000, Number(o?.limit) || 200));
    if (typeof query !== 'string' || !query.length) fail('invalid', 'Empty search text');
    let re = null;
    if (regex) {
      try { re = new RegExp(query, caseSensitive ? 'gu' : 'giu'); } catch (err) { fail('invalid', `Invalid regular expression: ${err.message}`); }
    }
    // An expression can take forever on the wrong line, so it runs where it can be stopped.
    if (re && !opts.inWorker) return searchInWorker(query, { caseSensitive, wholeWord, regex, limit });
    const needle = caseSensitive ? query : foldCase(query);
    const wordChar = /[\p{L}\p{N}_]/u;
    const isWord = (s, i, len) => !(i > 0 && wordChar.test(s[i - 1])) && !(i + len < s.length && wordChar.test(s[i + len]));

    const files = (await walk(root, '')).filter((f) => f.type === 'file' && SEARCH_EXT.has(extOf(f.path)))
      .sort((x, y) => (x.path < y.path ? -1 : 1));
    const results = [];
    let total = 0;
    let truncated = false;
    let lastYield = Date.now();
    for (const f of files) {
      if (Date.now() - lastYield > 30) { await new Promise((r) => setImmediate(r)); lastYield = Date.now(); }
      const st = await stat(f.abs).catch(() => null);
      if (!st || st.size > MAX_READ) continue;
      const text = await readFile(f.abs, 'utf8').catch(() => null);
      if (text == null) continue;
      const lines = text.split(/\r?\n/);
      const matches = [];
      for (let ln = 0; ln < lines.length && !truncated; ln++) {
        const line = lines[ln];
        if (re) {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(line))) {
            if (m[0].length === 0) { re.lastIndex++; continue; }
            if (!wholeWord || isWord(line, m.index, m[0].length)) matches.push({ line: ln + 1, col: m.index + 1, length: m[0].length, text: line.slice(0, 500) });
            if (total + matches.length >= limit) { truncated = true; break; }
          }
        } else {
          const hay = caseSensitive ? line : foldCase(line);
          let i = hay.indexOf(needle);
          while (i !== -1) {
            if (!wholeWord || isWord(line, i, needle.length)) matches.push({ line: ln + 1, col: i + 1, length: needle.length, text: line.slice(0, 500) });
            if (total + matches.length >= limit) { truncated = true; break; }
            i = hay.indexOf(needle, i + Math.max(1, needle.length));
          }
        }
      }
      if (matches.length) {
        total += matches.length;
        const h1 = text.match(/^#\s+(.+)$/m);
        results.push({ path: f.path, title: h1 ? h1[1].trim() : path.posix.basename(noMd(f.path)), matches });
      }
      if (truncated) break;
    }
    return { results, truncated };
  }

  let regexSearch = null;                             // ends the search that is still running
  function searchInWorker(query, options) {
    regexSearch?.({ results: [], truncated: false, cancelled: true });
    return new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'search-worker.js'), { workerData: { root, recoveryDir, query, options } });
      const end = (result, error) => {
        clearTimeout(timer);
        if (regexSearch === end) regexSearch = null;
        worker.terminate();
        if (error) reject(error); else resolve(result);
      };
      const timer = setTimeout(() => end(null, new VaultError('timeout', 'The search took too long')), opts.regexTimeout ?? REGEX_TIMEOUT_MS);
      worker.once('message', ({ ok, code, message, ...result }) => end(result, ok ? null : new VaultError(code, message)));
      worker.once('error', (err) => end(null, err));
      regexSearch = end;
    });
  }

  let findRun = 0;
  /** Notes whose text holds every word, with the line of the first one. A newer call ends an older one. */
  async function find(query, o = {}) {
    const mine = ++findRun;
    const words = typeof query === 'string' ? [...new Set(foldText(query).split(/\s+/).filter(Boolean))].slice(0, 12) : [];
    if (!words.length) fail('invalid', 'Empty search text');
    const limit = Math.max(1, Math.min(2000, Number(o?.limit) || 500));
    const results = [];
    const files = (await walk(root, '')).filter((x) => x.type === 'file' && extOf(x.path) === 'md');
    await eachFile(files, async (f) => {
      if (mine !== findRun || results.length >= limit) return false;
      const st = await stat(f.abs).catch(() => null);
      if (!st || st.size > MAX_READ) return true;
      const text = await readFile(f.abs, 'utf8').catch(() => null);
      if (text == null) return true;
      const folded = foldText(text);
      if (!words.every((w) => folded.includes(w))) return true;
      const lines = text.split(/\r?\n/);
      const line = lines.findIndex((l) => foldText(l).includes(words[0]));
      results.push({ path: f.path, line: line + 1, text: (lines[line] ?? '').trim().slice(0, 300) });
      return true;
    });
    if (mine !== findRun) return { results: [], cancelled: true };
    results.sort((x, y) => (x.path < y.path ? -1 : 1));
    return { results: results.slice(0, limit), truncated: results.length >= limit };
  }

  const drafts = new Map();                           // rel -> { draft, id }: version that the next draft replaces
  /**
   * Keeps text that could not be saved as a version of the file, so that file recovery lists it.
   * draft: the text is still being typed; the next copy with the same draft name takes the place of this one.
   */
  const keep = (rel, content, { draft = '' } = {}) => inTurn(rel, async () => {
    const p = await resolve(rel);
    if (typeof content !== 'string' || !TEXT_EXT.has(extOf(p.rel))) fail('invalid', 'Not a text file');
    const before = await listSnaps(p.rel);
    const id = await keepBytes(p.rel, Buffer.from(content, 'utf8'), true);
    const last = drafts.get(p.rel);
    const old = draft && last?.draft === draft ? last.id : '';
    if (old && old !== id) await fsp.unlink(path.join(snapDir(p.rel), `${old}.md`)).catch(() => {});
    if (draft && (id === old || !before.includes(id))) drafts.set(p.rel, { draft, id });
    else drafts.delete(p.rel);
    return { id };
  });

  /** Files with saved versions that are no longer in the folder, newest first. */
  async function lost() {
    const files = [];
    for (const name of await fsp.readdir(recoveryDir).catch(() => [])) {
      const rel = await fsp.readFile(path.join(recoveryDir, name, 'path.txt'), 'utf8').catch(() => null);
      if (!rel || path.basename(snapDir(rel)) !== name) continue;
      const last = (await listSnaps(rel)).pop();
      if (!last || await lstatOrNull(path.join(root, ...rel.split('/')))) continue;
      files.push({ path: rel, time: new Date(parseInt(last, 10)).toISOString() });
    }
    files.sort((x, y) => (x.time < y.time ? 1 : -1));
    return { files };
  }

  async function history(rel) {
    const r = clean(rel);
    const versions = [];
    for (const id of (await listSnaps(r)).reverse()) {
      const st = await fsp.stat(path.join(snapDir(r), `${id}.md`)).catch(() => null);
      if (st) versions.push({ id, time: new Date(parseInt(id, 10)).toISOString(), size: st.size });
    }
    return { versions };
  }

  async function readVersion(rel, id) {
    const r = clean(rel);
    if (typeof id !== 'string' || !/^\d+(-\d+)?$/.test(id)) fail('invalid', 'Invalid version');
    try {
      return { content: await fsp.readFile(path.join(snapDir(r), `${id}.md`), 'utf8') };
    } catch {
      fail('not-found', 'Version not found');
    }
  }

  function fileUrl(rel) {
    const r = clean(rel);
    return { url: 'app://notepelago/vault/' + r.split('/').map(encodeURIComponent).join('/') };
  }

  // For app://notepelago/vault/...: media only, same path safety.
  async function mediaPath(rel) {
    const p = await resolve(rel);
    if (!MEDIA_EXT.has(extOf(p.rel))) fail('forbidden', 'Only images, audio and video');
    const real = await fsp.realpath(p.abs).catch(() => null);
    if (!real) fail('not-found', 'Not found');
    if (!inside(real)) fail('forbidden', 'Outside the vault');
    const st = await fsp.stat(real);
    if (!st.isFile()) fail('not-found', 'Not a file');
    return { abs: real, ext: extOf(p.rel) };
  }

  async function absPath(rel) {
    const p = await resolve(rel, { allowRoot: true });
    return { abs: p.abs };
  }

  // ------------------------------------------------------------ watching
  function emit(ev) {
    for (const cb of listeners) {
      try { cb(ev); } catch { /* a failing listener must not stop the watcher */ }
    }
  }

  function isOwn(rel) {
    const t = own.get(rel);
    if (t === undefined) return false;
    if (now() - t > OWN_TTL) { own.delete(rel); return false; }
    return true;
  }

  async function flush() {
    batchTimer = null;
    const batch = pending;
    pending = new Map();
    for (const rel of batch.keys()) {
      const q = quiet.get(rel);
      if (q !== undefined && now() - q <= OWN_TTL) {
        const st0 = await lstatOrNull(path.join(root, ...rel.split('/')));
        if (st0) known?.add(rel); else known?.delete(rel);
        continue;
      }
      const abs = path.join(root, ...rel.split('/'));
      const st = await lstatOrNull(abs);
      let type;
      if (!st) {
        if (known && !known.has(rel) && ![...known].some((k) => k.startsWith(rel + '/'))) continue;
        type = 'unlink';
        if (known) for (const k of [...known]) if (k === rel || k.startsWith(rel + '/')) known.delete(k);
      } else if (st.isDirectory()) {
        if (known && known.has(rel)) continue;          // folder content changed: file events follow
        type = 'add';
        known?.add(rel);
      } else {
        type = known && !known.has(rel) ? 'add' : 'change';
        known?.add(rel);
      }
      let mine = isOwn(rel);
      if (mine && type === 'change' && lastWritten.has(rel)) {      // another program may have written right after us
        const buf = await fsp.readFile(abs).catch(() => null);
        mine = !buf || sha256(buf) === lastWritten.get(rel);
      }
      emit({ type, path: rel, own: mine });
    }
    for (const [k, t] of own) if (now() - t > OWN_TTL) own.delete(k);
    for (const [k, t] of quiet) if (now() - t > OWN_TTL) quiet.delete(k);
  }

  function onRaw(_event, filename) {
    if (!filename) return;
    const rel = String(filename).split(path.sep).join('/');
    const parts = rel.split('/');
    if (parts.some((p) => p.startsWith('.') || p === 'node_modules')) return;
    pending.set(rel, true);
    if (!batchTimer) batchTimer = setTimeout(flush, BATCH_MS);
  }

  async function watch() {
    if (watcher) return;
    known = new Set((await walk(root, '')).map((f) => f.path));
    watcher = fs.watch(root, { recursive: true, persistent: false }, onRaw);
    watcher.on('error', () => {});
  }

  function onChange(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  function close() {
    if (watcher) watcher.close();
    watcher = null;
    if (batchTimer) clearTimeout(batchTimer);
    batchTimer = null;
    listeners.clear();
  }

  // Every public operation: turn errors into { ok:false }.
  const wrap = (fn) => async (...args) => {
    try {
      const r = await fn(...args);
      return { ok: true, ...(r || {}) };
    } catch (err) {
      if (err instanceof VaultError) return { ok: false, code: err.code, message: err.message, ...(err.extra || {}) };
      const code = err && err.code === 'EEXIST' ? 'exists' : errCode(err);
      return { ok: false, code, message: String(err && err.message || err) };
    }
  };

  return {
    root,
    info: wrap(info),
    tree: wrap(tree),
    read: wrap(read),
    write: wrap(write),
    create: wrap(create),
    mkdir: wrap(mkdir),
    rename: wrap(rename),
    duplicate: wrap(duplicate),
    trash: wrap(trash),
    search: wrap(search),
    find: wrap(find),
    keep: wrap(keep),
    history: wrap(history),
    lost: wrap(lost),
    readVersion: wrap(readVersion),
    fileUrl: wrap(async (rel) => fileUrl(rel)),
    mediaPath: wrap(mediaPath),
    absPath: wrap(absPath),
    isReadOnly,
    watch,
    onChange,
    close,
  };
}

module.exports = { createVault, foldCase, MEDIA_EXT };
