// Unit tests for electron/vault.js. Run: node --test electron/
// Every run builds a synthetic vault in the system temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { createVault } = require('./vault.js');

const BASE = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'notepelago-vault-'));
const ROOT = path.join(BASE, 'vault');
const RECOVERY = path.join(BASE, 'recovery');
const TRASHBIN = path.join(BASE, 'trash');
const OUTSIDE = path.join(BASE, 'outside');
const READ_ONLY = ['logs/**', 'archive/v3/**', 'data/v3/**', 'script.py', '*.sh', '*.desktop', 'RULES.md', 'LICENSE.md'];
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const files = {
  'notes/intro.md': '# Intro\n\nHello [[boat]] and [[boat|alias]] with [[boat#Heading]] and ![[boat]].\nPath: [[folder/boat]] · similar: [[boat-2]] · [[boat-2|other]] · [[boatx]]\n',
  'folder/boat.md': '# Boat\n\n## Heading\nBody\n',
  'folder/boat-2.md': '# Boat 2\n',
  'boatx.md': '# Boatx\n',
  'other/link.md': 'Full path: [[folder/boat.md]] and [[folder/boat-2]]\n',
  'logs/r1.md': '---\n{"event_id":"r1"}\n---\nrecord\n',
  'archive/v3/2026-11-18.md': 'archived\n',
  'archive/normal.md': 'plain archive\n',
  'data/v3/outcomes.md': 'x\n',
  'RULES.md': 'rules\n',
  'LICENSE.md': 'license\n',
  'script.py': 'print(1)\n',
  'root.sh': 'echo\n',
  'App.desktop': '[Desktop Entry]\n',
  'projects/sub.sh': 'echo sub\n',
  'search.md': '# Search\nİstanbul ılık bir gün. INDEX dosyası. ışık ve IŞIK.\nkapı Kapı\n',
  '.obsidian/app.json': '{}',
  'image.png': 'PNG',
  'paper.pdf': 'PDF',
  'page.html': '<p>x</p>\n',
};

let vault;
const trashed = [];
let extra = 0;
// A second vault object over the same root, for tests that need their own hooks or clock.
const openVault = (t, opts = {}) => {
  const v = createVault({ root: ROOT, recoveryDir: path.join(BASE, `recovery-${++extra}`), trash: async () => {}, ...opts });
  t.after(() => v.close());
  return v;
};
const failWith = (code) => Object.assign(new Error(`injected ${code}`), { code });

test.before(async () => {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(ROOT, rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, content);
  }
  await fsp.mkdir(OUTSIDE, { recursive: true });
  await fsp.writeFile(path.join(OUTSIDE, 'hidden.md'), 'outside secret\n');
  await fsp.symlink(OUTSIDE, path.join(ROOT, 'out-folder'));
  await fsp.symlink(path.join(OUTSIDE, 'hidden.md'), path.join(ROOT, 'out-file.md'));
  await fsp.mkdir(TRASHBIN, { recursive: true });
  vault = createVault({
    root: ROOT,
    recoveryDir: RECOVERY,
    readOnly: READ_ONLY,
    trash: async (abs) => {                       // fake trash: moves the file out of the vault
      trashed.push(abs);
      await fsp.rename(abs, path.join(TRASHBIN, `${trashed.length}-${path.basename(abs)}`));
    },
  });
});

test.after(async () => {
  vault?.close();
  await fsp.rm(BASE, { recursive: true, force: true });
});

test('tests run in the temp folder only', () => {
  assert.ok(ROOT.startsWith(fs.realpathSync.native(os.tmpdir()) + path.sep));
  assert.ok(ROOT.includes('notepelago-vault-'));
});

test('path safety: reads and writes are refused', async () => {
  const bad = ['../README.md', 'notes/../../x.md', '/etc/passwd', '.obsidian/app.json',
    'notes/.hidden.md', 'a\0b.md', 'out-folder/hidden.md', 'out-file.md', 'node_modules/x.md'];
  for (const p of bad) {
    const r = await vault.read(p);
    assert.equal(r.ok, false, `read ${JSON.stringify(p)}`);
    assert.equal(r.code, 'forbidden', `read code ${JSON.stringify(p)}: ${r.code}`);
    const w = await vault.write(p, 'x', null);
    assert.equal(w.code, 'forbidden', `write ${JSON.stringify(p)}: ${w.code}`);
  }
  // creating a file through a symlink is refused too; nothing changes outside
  const c = await vault.create('out-folder/new.md', 'x');
  assert.equal(c.code, 'forbidden');
  assert.equal(fs.existsSync(path.join(OUTSIDE, 'new.md')), false);
  assert.equal(await fsp.readFile(path.join(OUTSIDE, 'hidden.md'), 'utf8'), 'outside secret\n');
  const rn = await vault.rename('boatx.md', 'out-folder/boatx.md');
  assert.equal(rn.code, 'forbidden');
  const t = await vault.trash('out-file.md');
  assert.equal(t.code, 'forbidden');
  assert.equal((await vault.read('')).code, 'invalid');
});

test('read-only globs: write, rename and trash are refused', async () => {
  const ro = ['logs/r1.md', 'archive/v3/2026-11-18.md', 'data/v3/outcomes.md', 'RULES.md',
    'LICENSE.md', 'script.py', 'root.sh', 'App.desktop'];
  for (const p of ro) {
    const before = await fsp.readFile(path.join(ROOT, p));
    const r = await vault.read(p);
    assert.equal(r.ok, true, p);
    assert.equal(r.readOnly, true, p);
    assert.equal((await vault.write(p, 'changed', r.sha256)).code, 'read-only', `write ${p}`);
    assert.equal((await vault.rename(p, 'moved/' + path.basename(p))).code, 'read-only', `rename ${p}`);
    assert.equal((await vault.trash(p)).code, 'read-only', `trash ${p}`);
    assert.deepEqual(await fsp.readFile(path.join(ROOT, p)), before);
  }
  assert.equal((await vault.create('logs/new.md', 'x')).code, 'read-only');
  assert.equal((await vault.mkdir('archive/v3/sub')).code, 'read-only');
  assert.equal((await vault.rename('boatx.md', 'logs/boatx.md')).code, 'read-only');
  assert.equal((await vault.trash('archive')).code, 'read-only');       // holds archive/v3
  assert.equal((await vault.trash('logs')).code, 'read-only');
  assert.equal((await vault.rename('data', 'facts')).code, 'read-only');
  assert.equal(trashed.length, 0);
  // *.sh outside the root folder is not read-only
  const sub = await vault.read('projects/sub.sh');
  assert.equal(sub.readOnly, false);
  const w = await vault.write('projects/sub.sh', 'echo new\n', sub.sha256);
  assert.equal(w.ok, true);
});

test('nothing is read-only without the readOnly option', async (t) => {
  const v = openVault(t);
  assert.deepEqual((await v.info()).readOnlyGlobs, []);
  const r = await v.read('logs/r1.md');
  assert.equal(r.readOnly, false);
  assert.equal((await v.write('logs/r1.md', r.content, r.sha256)).ok, true);
});

test('create, and exists when the file is already there', async () => {
  const c = await vault.create('new/deep/folder/note.md', '# New\n');
  assert.equal(c.ok, true);
  assert.equal(c.path, 'new/deep/folder/note.md');
  assert.equal(c.sha256, sha(Buffer.from('# New\n')));
  assert.equal(await fsp.readFile(path.join(ROOT, 'new/deep/folder/note.md'), 'utf8'), '# New\n');
  assert.equal((await vault.create('new/deep/folder/note.md', 'other')).code, 'exists');
  assert.equal((await vault.write('boatx.md', 'x', null)).code, 'exists');
  assert.equal(await fsp.readFile(path.join(ROOT, 'boatx.md'), 'utf8'), '# Boatx\n');
  const m = await vault.mkdir('empty-folder');
  assert.equal(m.ok, true);
  assert.equal((await vault.mkdir('empty-folder')).code, 'exists');
  const e = await vault.create('empty.md');
  assert.equal(e.ok, true);
  assert.equal(await fsp.readFile(path.join(ROOT, 'empty.md'), 'utf8'), '');
});

test('create without hard links: still works and never overwrites', async (t) => {
  for (const code of ['EPERM', 'ENOTSUP', 'ENOSYS', 'EISDIR']) {
    const v = openVault(t, { hooks: { link: async () => { throw failWith(code); } } });
    const rel = `nolink/${code}.md`;
    const c = await v.create(rel, 'first\n');
    assert.equal(c.ok, true, `${code}: ${c.message}`);
    assert.equal(c.sha256, sha('first\n'));
    assert.equal((await v.create(rel, 'second\n')).code, 'exists');
    assert.equal(await fsp.readFile(path.join(ROOT, rel), 'utf8'), 'first\n');
    assert.equal((await v.duplicate(rel)).path, `nolink/${code} 1.md`);
  }
  // a file that appears between the failed link and the fallback is kept
  const late = path.join(ROOT, 'nolink/late.md');
  const race = openVault(t, { hooks: { link: async () => { await fsp.writeFile(late, 'theirs\n'); throw failWith('EPERM'); } } });
  assert.equal((await race.create('nolink/late.md', 'ours\n')).code, 'exists');
  assert.equal(await fsp.readFile(late, 'utf8'), 'theirs\n');
  // other link errors are reported, not worked around
  const io = openVault(t, { hooks: { link: async () => { throw failWith('EIO'); } } });
  assert.equal((await io.create('nolink/io.md', 'x')).code, 'io');
  // a failed fallback write leaves no half-written note
  const full = openVault(t, { hooks: {
    link: async () => { throw failWith('EPERM'); },
    writeNew: async (fh) => { await fh.writeFile('ha'); throw failWith('ENOSPC'); },
  } });
  assert.equal((await full.create('nolink/full.md', 'half\n')).code, 'io');
  const left = await fsp.readdir(path.join(ROOT, 'nolink'));
  assert.deepEqual(left.filter((n) => n.endsWith('.tmp') || n === 'io.md' || n === 'full.md'), []);
});

test('write with the right sha: exact bytes, CRLF, BOM, non-ASCII and emoji path', async () => {
  const rel = '🔮 Çalışma/Şükrü ığdır 📝.md';
  const first = '\uFEFF# Heading\r\nline 1\r\nline 2 — ü ö ç ş ğ ı İ 😀\r\n';
  const c = await vault.create(rel, first);
  assert.equal(c.ok, true);
  const disk1 = await fsp.readFile(path.join(ROOT, rel));
  assert.deepEqual(disk1, Buffer.from(first, 'utf8'));
  assert.equal(disk1[0], 0xef);   // BOM kept
  const r = await vault.read(rel);
  assert.equal(r.content, first);
  assert.equal(r.sha256, sha(disk1));
  const next = r.content.replace('line 2', 'line İKİ') + 'more\r\n';
  const w = await vault.write(rel, next, r.sha256);
  assert.equal(w.ok, true);
  const disk2 = await fsp.readFile(path.join(ROOT, rel));
  assert.deepEqual(disk2, Buffer.from(next, 'utf8'));
  assert.equal(w.sha256, sha(disk2));
  assert.ok(disk2.includes(Buffer.from('\r\n')));
  // no temp file left
  const left = (await fsp.readdir(path.join(ROOT, '🔮 Çalışma'))).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(left, []);
});

test('wrong sha: conflict, disk unchanged', async () => {
  const rel = 'folder/boat-2.md';
  const before = await fsp.readFile(path.join(ROOT, rel));
  const w = await vault.write(rel, 'overwrite', 'a'.repeat(64));
  assert.equal(w.ok, false);
  assert.equal(w.code, 'conflict');
  assert.equal(w.current.content, before.toString('utf8'));
  assert.equal(w.current.sha256, sha(before));
  assert.deepEqual(await fsp.readFile(path.join(ROOT, rel)), before);
  assert.equal((await vault.write('missing.md', 'x', 'a'.repeat(64))).code, 'not-found');
});

test('recovery: a version is kept before a write and can be read back', async () => {
  const rel = 'notes/version.md';
  await vault.create(rel, 'first content\n');
  assert.deepEqual((await vault.history(rel)).versions, []);
  const r = await vault.read(rel);
  assert.equal((await vault.write(rel, 'second content\n', r.sha256)).ok, true);
  const h = await vault.history(rel);
  assert.equal(h.ok, true);
  assert.equal(h.versions.length, 1);
  assert.equal(h.versions[0].size, Buffer.byteLength('first content\n'));
  const v = await vault.readVersion(rel, h.versions[0].id);
  assert.equal(v.content, 'first content\n');
  assert.equal(await fsp.readFile(path.join(RECOVERY, sha(rel).slice(0, 24), 'path.txt'), 'utf8'), rel);
  assert.equal((await vault.readVersion(rel, '../x')).code, 'invalid');
  assert.equal((await vault.readVersion(rel, '1')).code, 'not-found');
});

test('rename: every wikilink form is updated, similar names are left alone', async () => {
  const r = await vault.rename('folder/boat.md', 'folder/new boat.md', { updateLinks: true });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.path, 'folder/new boat.md');
  assert.deepEqual([...r.updatedFiles].sort(), ['notes/intro.md', 'other/link.md']);
  assert.equal(fs.existsSync(path.join(ROOT, 'folder/boat.md')), false);
  assert.equal(await fsp.readFile(path.join(ROOT, 'folder/new boat.md'), 'utf8'), files['folder/boat.md']);
  assert.equal(await fsp.readFile(path.join(ROOT, 'notes/intro.md'), 'utf8'),
    '# Intro\n\nHello [[new boat]] and [[new boat|alias]] with [[new boat#Heading]] and ![[new boat]].\n' +
    'Path: [[folder/new boat]] · similar: [[boat-2]] · [[boat-2|other]] · [[boatx]]\n');
  assert.equal(await fsp.readFile(path.join(ROOT, 'other/link.md'), 'utf8'),
    'Full path: [[folder/new boat.md]] and [[folder/boat-2]]\n');
  // the old content of an updated file is in recovery
  const h = await vault.history('notes/intro.md');
  assert.ok(h.versions.length >= 1);
  assert.equal((await vault.readVersion('notes/intro.md', h.versions[0].id)).content, files['notes/intro.md']);
  // exists when the target is taken
  assert.equal((await vault.rename('boatx.md', 'folder/boat-2.md')).code, 'exists');
  assert.equal((await vault.rename('missing.md', 'x.md')).code, 'not-found');
});

test('folder rename: path links are updated', async () => {
  const r = await vault.rename('folder', 'store/new-folder', { updateLinks: true });
  assert.equal(r.ok, true, r.message);
  assert.ok(fs.existsSync(path.join(ROOT, 'store/new-folder/new boat.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'store/new-folder/boat-2.md')));
  const g = await fsp.readFile(path.join(ROOT, 'notes/intro.md'), 'utf8');
  assert.match(g, /Path: \[\[store\/new-folder\/new boat\]\]/);
  assert.match(g, /Hello \[\[new boat\]\] and \[\[new boat\|alias\]\]/);   // a bare name stays
  assert.match(g, /similar: \[\[boat-2\]\]/);
  assert.equal(await fsp.readFile(path.join(ROOT, 'other/link.md'), 'utf8'),
    'Full path: [[store/new-folder/new boat.md]] and [[store/new-folder/boat-2]]\n');
  assert.equal((await vault.rename('store', 'store/inner')).code, 'invalid');
});

test('case-only rename works for files and folders; a hard link to the same file is not overwritten', async () => {
  await vault.create('case/readme.md', 'x\n');
  assert.equal((await vault.rename('case/readme.md', 'case/README.md')).ok, true);
  assert.deepEqual(await fsp.readdir(path.join(ROOT, 'case')), ['README.md']);
  assert.equal((await vault.rename('case', 'Case')).ok, true);
  assert.ok((await fsp.readdir(ROOT)).includes('Case'));
  assert.equal((await vault.read('Case/README.md')).content, 'x\n');
  await fsp.link(path.join(ROOT, 'Case/README.md'), path.join(ROOT, 'Case/twin.md'));
  assert.equal((await vault.rename('Case/README.md', 'Case/twin.md')).code, 'exists');
});

test('search: Turkish letter case (İ/i, I/ı)', async () => {
  const find = async (q, o) => {
    const r = await vault.search(q, o);
    assert.equal(r.ok, true, r.message);
    return r.results.find((x) => x.path === 'search.md');
  };
  const a = await find('istanbul');
  assert.ok(a, 'istanbul → İstanbul');
  assert.equal(a.title, 'Search');
  assert.deepEqual({ line: a.matches[0].line, col: a.matches[0].col, length: a.matches[0].length }, { line: 2, col: 1, length: 8 });
  assert.ok(await find('İSTANBUL'));
  assert.ok(await find('ILIK'), 'ILIK → ılık');
  assert.ok(await find('index'), 'index → INDEX');
  const k = await find('ışık');
  assert.equal(k.matches.length, 2, 'ışık and IŞIK');
  const cs = await find('Kapı', { caseSensitive: true });
  assert.equal(cs.matches.length, 1);
  assert.equal(cs.matches[0].col, 6);
  assert.equal(await find('stanbu', { wholeWord: true }), undefined);
  const rx = await find('ı[sş]ık', { regex: true });
  assert.ok(rx);
  assert.equal((await vault.search('(', { regex: true })).code, 'invalid');
  const lim = await vault.search('a', { limit: 3 });
  assert.equal(lim.truncated, true);
  assert.equal(lim.results.reduce((n, x) => n + x.matches.length, 0), 3);
});

test('find: every word somewhere in the note, accents and Turkish letters folded', async () => {
  const r = await vault.find('KAPI istanbul');
  assert.deepEqual(r.results, [{ path: 'search.md', line: 3, text: 'kapı Kapı' }]);
  assert.equal((await vault.find('kapi nowhere-at-all')).results.length, 0);
  assert.equal((await vault.find('   ')).code, 'invalid');
  assert.equal((await vault.find('a', { limit: 1 })).truncated, true);
  const [first, second] = await Promise.all([vault.find('kapi'), vault.find('ilik')]);
  assert.deepEqual([first.cancelled, second.results.map((x) => x.path)], [true, ['search.md']]);
});

test('trash: uses the injected function, keeps a recovery version first', async () => {
  await vault.create('to-delete.md', 'content to delete\n');
  const t = await vault.trash('to-delete.md');
  assert.equal(t.ok, true, t.message);
  assert.equal(trashed.at(-1), path.join(ROOT, 'to-delete.md'));
  assert.equal(fs.existsSync(path.join(ROOT, 'to-delete.md')), false);
  const h = await vault.history('to-delete.md');
  assert.equal((await vault.readVersion('to-delete.md', h.versions[0].id)).content, 'content to delete\n');
  assert.equal((await vault.trash('to-delete.md')).code, 'not-found');
  await vault.create('trash-folder/a.md', 'a\n');
  assert.equal((await vault.trash('trash-folder')).ok, true);
  assert.equal(fs.existsSync(path.join(ROOT, 'trash-folder')), false);
});

test('tree, duplicate, fileUrl, media path', async () => {
  const t = await vault.tree();
  assert.equal(t.ok, true);
  const paths = t.entries.map((e) => e.path);
  assert.ok(paths.includes('notes/intro.md'));
  assert.ok(!paths.some((p) => p.split('/').some((s) => s.startsWith('.'))), 'no hidden entries');
  assert.ok(!paths.includes('out-folder') && !paths.includes('out-file.md'), 'no symlinks');
  assert.deepEqual(paths, [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  const e = t.entries.find((x) => x.path === 'boatx.md');
  assert.equal(e.type, 'file'); assert.equal(e.ext, 'md'); assert.equal(e.size, 8);
  const d = await vault.duplicate('boatx.md');
  assert.equal(d.path, 'boatx 1.md');
  assert.equal((await vault.duplicate('boatx.md')).path, 'boatx 2.md');
  assert.equal((await vault.duplicate('logs/r1.md')).code, 'read-only');
  assert.equal((await vault.fileUrl('🔮 a/b c.png')).url, 'app://notepelago/vault/%F0%9F%94%AE%20a/b%20c.png');
  assert.equal((await vault.mediaPath('image.png')).ok, true);
  for (const p of ['boatx.md', 'page.html', 'paper.pdf', '../x.png']) assert.equal((await vault.mediaPath(p)).code, 'forbidden', p);
  const info = await vault.info();
  assert.equal(info.root, ROOT);
  assert.deepEqual(info.readOnlyGlobs, READ_ONLY);
});

test('cloud placeholders: unreadable files and folders do not break tree or search', async (t) => {
  await vault.create('cloud/online.md', 'needle\n');
  await vault.create('cloud/local.md', 'needle\n');
  await vault.create('cloud/offline/deep.md', 'needle\n');
  const is = (abs, rel) => path.relative(ROOT, String(abs)).split(path.sep).join('/') === rel;
  const v = openVault(t, { hooks: {
    readFile: (abs, ...a) => (is(abs, 'cloud/online.md') ? Promise.reject(failWith('UNKNOWN')) : fsp.readFile(abs, ...a)),
    readdir: async (abs, o) => {
      if (is(abs, 'cloud/offline')) throw failWith('EIO');
      const list = await fsp.readdir(abs, o);
      // Windows lists a placeholder as a link
      for (const d of list) if (d.name === 'local.md') Object.assign(d, { isSymbolicLink: () => true, isFile: () => false });
      return list;
    },
    stat: (abs) => (is(abs, 'boatx.md') ? Promise.reject(failWith('EIO')) : fsp.stat(abs)),
  } });
  const tree = await v.tree();
  assert.equal(tree.ok, true, tree.message);
  const paths = tree.entries.map((e) => e.path);
  assert.deepEqual(paths.filter((p) => p.startsWith('cloud')), ['cloud', 'cloud/local.md', 'cloud/offline', 'cloud/online.md']);
  assert.ok(!paths.includes('boatx.md') && !paths.includes('out-folder') && !paths.includes('out-file.md'));
  const s = await v.search('needle');
  assert.equal(s.ok, true, s.message);
  assert.deepEqual(s.results.map((r) => r.path), ['cloud/local.md']);
  assert.equal((await v.read('cloud/online.md')).code, 'io');
});

test('root given in another letter case (Windows)', { skip: process.platform !== 'win32' && 'case-insensitive disks only' }, async (t) => {
  const v = openVault(t, { root: ROOT.toUpperCase() });
  const r = await v.read('notes/intro.md');
  assert.equal(r.ok, true, r.message);
});

test('watch: outside and own changes, batched over 150 ms', async () => {
  await vault.watch();
  const events = [];
  const off = vault.onChange((ev) => events.push(ev));
  const waitFor = async (pred, ms = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const hit = events.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  };
  await fsp.writeFile(path.join(ROOT, 'notes/outside-write.md'), 'from outside\n');
  const add = await waitFor((e) => e.path === 'notes/outside-write.md');
  assert.ok(add, 'outside add event');
  assert.equal(add.type, 'add');
  assert.equal(add.own, false);
  const r = await vault.read('boatx.md');
  await vault.write('boatx.md', '# Boatx changed\n', r.sha256);
  const ch = await waitFor((e) => e.path === 'boatx.md');
  assert.ok(ch, 'own write event');
  assert.equal(ch.type, 'change');
  assert.equal(ch.own, true);
  await fsp.unlink(path.join(ROOT, 'notes/outside-write.md'));
  const un = await waitFor((e) => e.path === 'notes/outside-write.md' && e.type === 'unlink');
  assert.ok(un, 'unlink event');
  await vault.rename('boatx 2.md', 'boatx-two.md');
  const rn = await waitFor((e) => e.type === 'rename');
  assert.deepEqual({ ...rn }, { type: 'rename', path: 'boatx-two.md', from: 'boatx 2.md', own: true });
  await fsp.writeFile(path.join(ROOT, '.obsidian/app.json'), '{"a":1}');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(events.some((e) => e.path.startsWith('.')), false, 'no hidden events');
  assert.equal(events.some((e) => e.path.endsWith('.tmp')), false, 'no temp file events');
  off();
});

const contentsOf = async (v, rel) => {
  const h = await v.history(rel);
  return Promise.all(h.versions.map((x) => v.readVersion(rel, x.id).then((y) => y.content)));
};

test('recovery: snapshot "force" keeps the overwritten content within 5 minutes too', async () => {
  const rel = 'recovery/force.md';
  await vault.create(rel, 'v0\n');
  let r = await vault.read(rel);
  await vault.write(rel, 'v1\n', r.sha256);                // first write: v0 is kept
  r = await vault.read(rel);
  await vault.write(rel, 'v2\n', r.sha256);                // within 5 minutes, over our own v1: not kept
  assert.equal((await vault.history(rel)).versions.length, 1, 'plain autosave keeps the 5 minute gap');
  r = await vault.read(rel);
  const w = await vault.write(rel, 'v3\n', r.sha256, { snapshot: 'force' });
  assert.equal(w.ok, true, w.message);
  const contents = await contentsOf(vault, rel);
  assert.ok(contents.includes('v2\n'), `force must keep v2: ${JSON.stringify(contents)}`);
});

test('recovery: content from another program is always kept, within 5 minutes too', async () => {
  const rel = 'recovery/outside.md';
  await vault.create(rel, 'A\n');
  let r = await vault.read(rel);
  await vault.write(rel, 'B\n', r.sha256);                 // A is kept, our last write is B
  await fsp.writeFile(path.join(ROOT, rel), 'OUTSIDE\n');  // another program
  r = await vault.read(rel);
  assert.equal(r.content, 'OUTSIDE\n');
  const w = await vault.write(rel, 'C\n', r.sha256);
  assert.equal(w.ok, true, `${w.code}: ${w.message}`);
  const contents = await contentsOf(vault, rel);
  assert.ok(contents.includes('OUTSIDE\n'), `outside content must be kept: ${JSON.stringify(contents)}`);
});

test('recovery: 50 versions are kept per file', async (t) => {
  let clock = Date.parse('2026-11-01T00:00:00Z');
  const v = openVault(t, { now: () => (clock += 1000) });
  const rel = 'recovery/fifty.md';
  await v.create(rel, 'x0\n');
  for (let i = 1; i <= 60; i++) {
    const r = await v.read(rel);
    assert.equal((await v.write(rel, `x${i}\n`, r.sha256, { snapshot: 'force' })).ok, true);
  }
  const h = await v.history(rel);
  assert.equal(h.versions.length, 50);
  assert.equal((await v.readVersion(rel, h.versions[0].id)).content, 'x59\n', 'newest version first');
});

test('rename check: nothing changes when a linking file is not writable', async () => {
  await vault.create('check/target.md', '# Target\n');
  await vault.create('check/locked.md', 'see [[target]]\n');
  await vault.create('check/open.md', 'see [[target]]\n');
  await fsp.chmod(path.join(ROOT, 'check/locked.md'), 0o444);
  try {
    const r = await vault.rename('check/target.md', 'check/target-new.md', { updateLinks: true });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'read-only');
    assert.deepEqual(r.blocked, ['check/locked.md']);
    assert.ok(fs.existsSync(path.join(ROOT, 'check/target.md')), 'source still there');
    assert.equal(fs.existsSync(path.join(ROOT, 'check/target-new.md')), false);
    assert.equal(await fsp.readFile(path.join(ROOT, 'check/open.md'), 'utf8'), 'see [[target]]\n');
  } finally {
    await fsp.chmod(path.join(ROOT, 'check/locked.md'), 0o644);
  }
});

test('one failed file after a move does not stop the rest, and the rename event is sent', async (t) => {
  const v = openVault(t, { hooks: { beforeLinkWrite: (p) => { if (p === 'after/b.md') throw failWith('EIO'); } } });
  await v.create('after/n.md', '# N\n');
  await v.create('after/a.md', '[[n]]\n');
  await v.create('after/b.md', '[[n]]\n');
  await v.create('after/c.md', '[[n]]\n');
  const evs = [];
  const off = v.onChange((e) => evs.push(e));
  const r = await v.rename('after/n.md', 'after/m.md', { updateLinks: true });
  off();
  assert.equal(r.ok, true, r.message);
  assert.equal(r.path, 'after/m.md');
  assert.deepEqual([...r.updatedFiles].sort(), ['after/a.md', 'after/c.md']);
  assert.deepEqual(r.failedFiles, [{ path: 'after/b.md', code: 'io' }]);
  assert.equal(await fsp.readFile(path.join(ROOT, 'after/c.md'), 'utf8'), '[[m]]\n');
  assert.equal(await fsp.readFile(path.join(ROOT, 'after/b.md'), 'utf8'), '[[n]]\n');
  assert.ok(evs.some((e) => e.type === 'rename' && e.path === 'after/m.md' && e.from === 'after/n.md'));
});

test('link update: leaves code blocks and inline code alone, keeps the table escape', async () => {
  await vault.create('code/target.md', '# H\n');
  const src = [
    'Text [[target]] here.',
    '```md',
    '[[target]] stays inside code',
    '```',
    '~~~',
    '[[target|code]]',
    '~~~',
    'Inline `[[target]]` and ``double `[[target]]` ``, outside ![[target]].',
    '| Column | Link |',
    '| --- | --- |',
    '| a | [[target\\|alias]] |',
    '| b | [[target#Heading\\|alias]] |',
    '',
  ].join('\n');
  await vault.create('code/source.md', src);
  const r = await vault.rename('code/target.md', 'code/new.md', { updateLinks: true });
  assert.equal(r.ok, true, r.message);
  const expected = src
    .replace('Text [[target]]', 'Text [[new]]')
    .replace('outside ![[target]]', 'outside ![[new]]')
    .replace('[[target\\|alias]]', '[[new\\|alias]]')
    .replace('[[target#Heading\\|alias]]', '[[new#Heading\\|alias]]');
  assert.equal(await fsp.readFile(path.join(ROOT, 'code/source.md'), 'utf8'), expected);
});

test('history follows a file through rename and move', async () => {
  await vault.create('hist/old.md', 'first\n');
  const r = await vault.read('hist/old.md');
  await vault.write('hist/old.md', 'second\n', r.sha256);
  assert.equal((await vault.rename('hist/old.md', 'hist/new.md')).ok, true);
  let contents = await contentsOf(vault, 'hist/new.md');
  assert.ok(contents.includes('first\n'), `file: ${JSON.stringify(contents)}`);
  assert.equal((await vault.rename('hist', 'hist-moved/inner')).ok, true);
  contents = await contentsOf(vault, 'hist-moved/inner/new.md');
  assert.ok(contents.includes('first\n') && contents.includes('second\n'), `folder: ${JSON.stringify(contents)}`);
});

test('file or folder without write permission: read-only, never overwritten silently', async () => {
  await vault.create('perm/locked.md', 'lock\n');
  await vault.create('perm/folder/inner.md', 'inner\n');
  const f = path.join(ROOT, 'perm/locked.md');
  const d = path.join(ROOT, 'perm/folder');
  // chmod has no effect on folders in Windows; close the folder with a real ACL (no adding or deleting files).
  const win = process.platform === 'win32';
  const aclUser = win ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : null;
  await fsp.chmod(f, 0o444);
  if (win) execFileSync('icacls', [d, '/deny', `${aclUser}:(WD,AD,DC)`], { stdio: 'ignore' });
  else await fsp.chmod(d, 0o555);
  try {
    const r = await vault.read('perm/locked.md');
    assert.equal(r.readOnly, true);
    const w = await vault.write('perm/locked.md', 'overwritten\n', r.sha256);
    assert.equal(w.code, 'read-only');
    assert.equal(await fsp.readFile(f, 'utf8'), 'lock\n');
    const r2 = await vault.read('perm/folder/inner.md');
    // Known on open only on POSIX: fs.access(W_OK) does not see folder ACLs in Windows.
    // There the refusal comes at save time (write/create below), and the content is safe.
    if (!win) assert.equal(r2.readOnly, true, 'file in a folder without write permission');
    assert.equal((await vault.write('perm/folder/inner.md', 'x\n', r2.sha256)).code, 'read-only');
    assert.equal((await vault.create('perm/folder/new.md', 'x')).code, 'read-only');
    assert.equal(await fsp.readFile(path.join(d, 'inner.md'), 'utf8'), 'inner\n');
  } finally {
    if (win) execFileSync('icacls', [d, '/remove:d', aclUser], { stdio: 'ignore' });
    else await fsp.chmod(d, 0o755);
    await fsp.chmod(f, 0o644);
  }
});

test('files that are not UTF-8 are never written, not even by a link update', async () => {
  const bytes = Buffer.from([0x67, 0xfc, 0x6e, 0x20, ...Buffer.from('[[enc-target]]')]);
  await fsp.writeFile(path.join(ROOT, 'enc.md'), bytes);
  await fsp.writeFile(path.join(ROOT, 'enc-target.md'), 'x\n');
  const r = await vault.read('enc.md');
  assert.deepEqual([r.ok, r.readOnly, r.encoding], [true, true, 'unknown']);
  assert.equal((await vault.write('enc.md', 'new', r.sha256)).code, 'read-only');
  const moved = await vault.rename('enc-target.md', 'enc-target2.md', { updateLinks: true });
  assert.deepEqual(moved.skippedFiles, [{ path: 'enc.md', code: 'encoding' }]);
  assert.ok((await fsp.readFile(path.join(ROOT, 'enc.md'))).equals(bytes));
});

test('keep: text that could not be saved is listed in the history', async () => {
  await vault.create('keep.md', 'on disk');
  assert.equal((await vault.keep('keep.md', 'my text')).ok, true);
  const { versions } = await vault.history('keep.md');
  assert.equal((await vault.readVersion('keep.md', versions[0].id)).content, 'my text');
  assert.equal((await vault.read('keep.md')).content, 'on disk');
});

test('two writes at once with the same hash: one wins, the other is a conflict', async () => {
  const { sha256 } = await vault.create('race.md', 'start');
  const results = await Promise.all([vault.write('race.md', 'one', sha256), vault.write('race.md', 'two', sha256)]);
  assert.deepEqual(results.map((r) => r.code ?? 'ok'), ['ok', 'conflict']);
});

test('a full disk leaves no temporary file behind', async (t) => {
  await vault.create('full.md', 'start');
  const v = openVault(t, { hooks: { writeTemp: async () => { throw failWith('ENOSPC'); } } });
  const { sha256 } = await v.read('full.md');
  assert.equal((await v.write('full.md', 'next', sha256)).code, 'io');
  assert.deepEqual(fs.readdirSync(ROOT).filter((name) => name.endsWith('.tmp')), []);
});

test('Windows: a colon in a name is refused', { skip: process.platform !== 'win32' }, async () => {
  assert.equal((await vault.create('Plan: x.md', 'x')).code, 'invalid');
});

test('rename: Markdown links change too, and dryRun only reports', async (t) => {
  const v = openVault(t);
  await v.create('md/D.md', '# D\n');
  await v.create('md/E.md', 'see [D](D.md) and [[./D]]\n');
  await v.create('md/other.md', 'nothing\n');
  const check = await v.rename('md/D.md', 'md/New D.md', { dryRun: true });
  assert.deepEqual(check.linkedFiles, ['md/E.md']);
  assert.ok(fs.existsSync(path.join(ROOT, 'md/D.md')));
  const r = await v.rename('md/D.md', 'md/New D.md', { updateLinks: true });
  assert.deepEqual(r.updatedFiles, ['md/E.md']);
  assert.equal(await fsp.readFile(path.join(ROOT, 'md/E.md'), 'utf8'), 'see [D](New%20D.md) and [[New D]]\n');
});

test('rename: a save of a linking note during the update is not overwritten', async (t) => {
  let saved;
  const v = openVault(t, { hooks: { beforeLinkWrite: async () => { saved = v.write('race/b.md', '[[race-n]] typed\n', sha); await new Promise((r) => setTimeout(r, 50)); } } });
  await v.create('race/race-n.md', '# N\n');
  const { sha256: sha } = await v.create('race/b.md', '[[race-n]]\n');
  assert.equal((await v.rename('race/race-n.md', 'race/race-m.md', { updateLinks: true })).ok, true);
  assert.equal((await saved).code, 'conflict');
  assert.equal(await fsp.readFile(path.join(ROOT, 'race/b.md'), 'utf8'), '[[race-m]]\n');
});

test('recovery: text that was typed and removed within 5 minutes is kept', async (t) => {
  const v = openVault(t);
  let { sha256: sha } = await v.create('peak.md', 'a\n');
  const long = 'a long paragraph that took a while to write\n';
  for (const text of ['a long\n', 'a long paragraph\n', long, 'a\n']) ({ sha256: sha } = await v.write('peak.md', text, sha));
  const { versions } = await v.history('peak.md');
  const texts = await Promise.all(versions.map(async (x) => (await v.readVersion('peak.md', x.id)).content));
  assert.ok(texts.includes(long));
  // the text just before the removal is kept too, even when an earlier one was longer
  for (const text of [long, 'another paragraph of nearly this length\n', '']) ({ sha256: sha } = await v.write('peak.md', text, sha));
  const now = await Promise.all((await v.history('peak.md')).versions.map(async (x) => (await v.readVersion('peak.md', x.id)).content));
  assert.ok(now.includes('another paragraph of nearly this length\n'));
  assert.ok(versions.length <= 3, `one version per change would push the old ones out: ${versions.length}`);
});

test('recovery: drafts replace each other, a decision keeps its own copy, lost files are listed', async (t) => {
  const v = openVault(t);
  await v.create('gone/x.md', 'on disk\n');
  for (const text of ['one', 'one two', 'one two three']) assert.equal((await v.keep('gone/x.md', text, { draft: 'one' })).ok, true);
  assert.equal((await v.history('gone/x.md')).versions.length, 1);
  await v.keep('gone/x.md', 'one two three');
  await v.keep('gone/x.md', 'later', { draft: 'one' });
  await v.keep('gone/x.md', 'another conflict', { draft: 'two' });
  const { versions } = await v.history('gone/x.md');
  assert.deepEqual(await Promise.all(versions.map(async (x) => (await v.readVersion('gone/x.md', x.id)).content)), ['another conflict', 'later', 'one two three']);
  assert.ok(!(await v.lost()).files.some((f) => f.path === 'gone/x.md'));
  fs.rmSync(path.join(ROOT, 'gone/x.md'));
  assert.ok((await v.lost()).files.some((f) => f.path === 'gone/x.md'));
});

test('a very long file name can be saved', async (t) => {
  const v = openVault(t);
  const name = `${'n'.repeat(240)}.md`;
  const { sha256: sha } = await v.create(name, 'a\n');
  assert.equal((await v.write(name, 'b\n', sha)).ok, true);
  fs.rmSync(path.join(ROOT, name));
});

test('search: an expression that never ends is stopped, others work', async (t) => {
  const v = openVault(t, { regexTimeout: 3000 });
  await v.create('regex.md', `${'a'.repeat(40)}!\n`);
  assert.equal((await v.search('^a{40}!$', { regex: true })).results[0].path, 'regex.md');
  assert.equal((await v.search('(', { regex: true })).code, 'invalid');
  assert.equal((await v.search('(a+)+$', { regex: true })).code, 'timeout');
  fs.rmSync(path.join(ROOT, 'regex.md'));
});

test('a locked file is reported at once: trying again later has to compare the text on disk again', async (t) => {
  let tries = 0;
  const v = openVault(t, { hooks: { replace: async () => { tries += 1; throw failWith('EPERM'); } } });
  const { sha256: sha } = await v.create('held.md', 'a\n');
  assert.equal((await v.write('held.md', 'mine\n', sha)).ok, false);
  assert.equal(tries, 1);
  await fsp.writeFile(path.join(ROOT, 'held.md'), 'theirs\n');
  assert.equal((await v.write('held.md', 'mine\n', sha)).code, 'conflict');
  assert.equal(await fsp.readFile(path.join(ROOT, 'held.md'), 'utf8'), 'theirs\n');
});

test('a note another program saves while the new text is being written is not replaced', async (t) => {
  let theirs = null;
  const file = path.join(ROOT, 'instant.md');
  const v = openVault(t, { hooks: { writeTemp: async (fh, data) => { await fh.writeFile(data); if (theirs) await fsp.writeFile(file, theirs); } } });
  const { sha256: first } = await v.create('instant.md', 'a\n');
  theirs = 'theirs\n';
  const r = await v.write('instant.md', 'mine\n', first);
  assert.deepEqual([r.code, r.current?.content, r.current?.sha256], ['conflict', 'theirs\n', sha('theirs\n')]);
  assert.equal(await fsp.readFile(file, 'utf8'), 'theirs\n');
  assert.equal((await fsp.readdir(ROOT)).some((n) => n.endsWith('.tmp')), false);
});

test('rename: a file that appears under the new name meanwhile is not replaced', async (t) => {
  const v = openVault(t, { hooks: { beforeMove: () => fsp.writeFile(path.join(ROOT, 'late/new.md'), 'theirs\n') } });
  await v.create('late/old.md', 'mine\n');
  assert.equal((await v.rename('late/old.md', 'late/new.md', { updateLinks: true })).code, 'exists');
  assert.equal(await fsp.readFile(path.join(ROOT, 'late/new.md'), 'utf8'), 'theirs\n');
  assert.equal(await fsp.readFile(path.join(ROOT, 'late/old.md'), 'utf8'), 'mine\n');
});

test('rename: a link update keeps what another program writes at the same time', async (t) => {
  let once = true;
  const file = path.join(ROOT, 'both/b.md');
  const v = openVault(t, { hooks: { beforeLinkWrite: async () => { if (once) { once = false; await fsp.writeFile(file, '[[both-n]] theirs\n'); } } } });
  await v.create('both/both-n.md', '# N\n');
  await v.create('both/b.md', '[[both-n]]\n');
  const r = await v.rename('both/both-n.md', 'both/both-m.md', { updateLinks: true });
  assert.deepEqual([r.updatedFiles, r.failedFiles], [['both/b.md'], []]);
  assert.equal(await fsp.readFile(file, 'utf8'), '[[both-m]] theirs\n');
});

test('after a conflict, the rest of a slow write by the other program is still reported', async (t) => {
  const file = path.join(ROOT, 'slow.md');
  await fsp.writeFile(file, 'a\n');
  const v = openVault(t, { hooks: { writeTemp: async (fh, data) => { await fh.writeFile(data); await fsp.writeFile(file, 'half'); } } });
  await v.watch();
  const events = [];
  v.onChange((e) => { if (e.path === 'slow.md') events.push(e); });
  assert.equal((await v.write('slow.md', 'mine\n', sha('a\n'))).code, 'conflict');
  await fsp.writeFile(file, 'half and the rest\n');
  for (let i = 0; i < 60 && !events.length; i += 1) await new Promise((r) => { setTimeout(r, 50); });
  assert.ok(events.length);
  assert.ok(events.every((e) => e.own === false));
});
