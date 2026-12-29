import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDocSession } from './doc-session.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');

function fakeVault(files) {
  const store = new Map(Object.entries(files));
  const calls = [];
  const v = {
    store,
    calls,
    failNext: null,
    async read(p) {
      if (!store.has(p)) return { ok: false, code: 'not-found' };
      const c = store.get(p);
      return { ok: true, content: c, sha256: sha(c), readOnly: false };
    },
    async write(p, content, expected, opts) {
      calls.push({ p, content, expected, opts });
      if (v.failNext) {
        const code = v.failNext;
        v.failNext = null;
        return { ok: false, code, message: 'fake ' + code };
      }
      const cur = store.get(p);
      if (expected === null) {
        if (cur != null) return { ok: false, code: 'exists' };
      } else {
        if (cur == null) return { ok: false, code: 'not-found' };
        if (sha(cur) !== expected) return { ok: false, code: 'conflict', current: { content: cur, sha256: sha(cur) } };
      }
      store.set(p, content);
      return { ok: true, sha256: sha(content) };
    },
    kept: new Map(),
    drafts: [],
    async keep(p, content, opts) {
      v.kept.set(p, content);
      v.drafts.push(opts?.draft);
      return { ok: true };
    },
  };
  return v;
}

/** Makes read() of one path wait until release() is called. */
function hold(vault, path) {
  const { read } = vault;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  vault.read = async (p) => {
    const r = await read(p);
    if (p === path) await gate;
    return r;
  };
  return release;
}

async function openWithEdit(vault) {
  const ses = createDocSession({ vault });
  const r = await ses.switchTo('a.md', () => '');
  assert.equal(r.ok, true);
  return { ses, text: r.text + 'USER TEXT' };
}

for (const [name, setup] of [
    ['conflict (the file changed outside)', (v) => v.store.set('a.md', 'outside change\n')],
    ['io error (the folder is not writable)', (v) => { v.failNext = 'io'; }],
    ['the file was deleted outside', (v) => v.store.delete('a.md')],
  ]) {
    test(`moving to another note: ${name} → the text is kept and the move is refused`, async () => {
    const vault = fakeVault({ 'a.md': 'A text ş\n', 'b.md': 'B text ş\n' });
    const { ses, text } = await openWithEdit(vault);
    setup(vault);
    const r = await ses.switchTo('b.md', () => text);
    assert.equal(r.ok, false, 'must not move while there is text that cannot be saved');
    assert.equal(ses.state.path, 'a.md', 'the session must still be on the old file');
    assert.ok(ses.isDirty(text), 'the text must still be unsaved, not dropped');
    assert.ok(['conflict', 'io', 'deleted'].includes(r.code));
    // explicit decision by the user: discard writes a copy first
    const d = await ses.discard(text);
    assert.equal(d.ok, true);
    assert.ok(vault.kept.get('a.md').endsWith('USER TEXT'));
    // now the move is free
    const r2 = await ses.switchTo('b.md', () => d.text);
    assert.equal(r2.ok, true);
    assert.equal(r2.text, 'B text ş\n');
  });
}

test('moving with clean text writes nothing; unsaved text that can be saved is saved first', async () => {
  const vault = fakeVault({ 'a.md': 'A\n', 'b.md': 'B\n' });
  const ses = createDocSession({ vault });
  await ses.switchTo('a.md', () => '');
  assert.equal((await ses.switchTo('b.md', () => 'A\n')).ok, true);
  assert.equal(vault.calls.length, 0);
  const r = await ses.switchTo('a.md', () => 'B changed\n');
  assert.equal(r.ok, true);
  assert.equal(vault.store.get('b.md'), 'B changed\n');
});

test('"Keep mine" sends snapshot:force; a normal save and a recreate do not', async () => {
  const vault = fakeVault({ 'a.md': 'A\n' });
  const ses = createDocSession({ vault });
  await ses.switchTo('a.md', () => '');
  assert.equal((await ses.save('A1\n')).ok, true);
  assert.equal(vault.calls.at(-1).opts, undefined);
  vault.store.set('a.md', 'outside\n');
  assert.equal((await ses.save('A2\n')).code, 'conflict');
  assert.equal((await ses.save('A2\n')).code, 'conflict', 'autosave does not write during a conflict');
  const r = await ses.save('A2\n', { force: true });
  assert.equal(r.ok, true);
  assert.deepEqual(vault.calls.at(-1).opts, { snapshot: 'force' });
  assert.equal(vault.store.get('a.md'), 'A2\n');
  vault.store.delete('a.md');
  assert.equal((await ses.save('A3\n')).code, 'deleted');
  assert.equal((await ses.save('A3\n')).code, 'deleted', 'a deleted file is not recreated by itself');
  assert.equal(vault.store.has('a.md'), false);
  assert.equal((await ses.save('A3\n', { recreate: true })).ok, true);
  assert.equal(vault.calls.at(-1).opts, undefined);
  assert.equal(vault.calls.at(-1).expected, null);
});

test('write rejected as read only: the text stays unsaved and the move is refused', async () => {
  const vault = fakeVault({ 'a.md': 'A\n', 'b.md': 'B\n' });
  const ses = createDocSession({ vault });
  await ses.switchTo('a.md', () => '');
  vault.failNext = 'read-only';
  const r = await ses.switchTo('b.md', () => 'A changed\n');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'write-denied');
  assert.equal(ses.state.readOnly, false, 'a rejected write does not make the document read only for good');
  assert.equal(ses.state.path, 'a.md');
});

test('change from outside: reload when clean, conflict when unsaved', async () => {
  const vault = fakeVault({ 'a.md': 'A\n' });
  const ses = createDocSession({ vault });
  await ses.switchTo('a.md', () => '');
  vault.store.set('a.md', 'A2\n');
  const e1 = ses.external(await vault.read('a.md'), 'A\n');
  assert.deepEqual(e1, { kind: 'reload', text: 'A2\n' });
  vault.store.set('a.md', 'A3\n');
  assert.equal(ses.external(await vault.read('a.md'), 'mine\n').kind, 'conflict');
  assert.equal(ses.takeDisk(), 'A3\n');
});

test('a rejected write (read-only/io) is not permanent; the next save writes once access is back', async () => {
  const vault = fakeVault({ 'a.md': 'A\n' });
  const ses = createDocSession({ vault });
  await ses.switchTo('a.md', () => '');
  vault.failNext = 'read-only';
  const r1 = await ses.save('A new\n');
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'write-denied');
  assert.equal(ses.state.readOnly, false, 'the document must stay editable');
  assert.ok(ses.isDirty('A new\n'));
  const r2 = await ses.save('A new\n'); // access is back, so this tries again
  assert.equal(r2.ok, true);
  assert.equal(vault.store.get('a.md'), 'A new\n');
  vault.failNext = 'io';
  assert.equal((await ses.save('A io\n')).code, 'io');
  assert.equal((await ses.save('A io\n')).ok, true);
});

test('read only file from read(): when access is granted later, an outside event updates the mode even if the content is the same', async () => {
  const vault = fakeVault({ 'r.md': 'R\n' });
  let ro = true;
  const read0 = vault.read;
  vault.read = async (p) => ({ ...(await read0(p)), readOnly: ro });
  const ses = createDocSession({ vault });
  await ses.switchTo('r.md', () => '');
  assert.equal(ses.state.readOnly, true);
  ro = false;
  const e = ses.external(await vault.read('r.md'), 'R\n');
  assert.equal(e.kind, 'mode');
  assert.equal(ses.state.readOnly, false);
});

test('two notes opened quickly: the slow first one never ends up in the session', async () => {
  const vault = fakeVault({ 'a.md': 'A', 'b.md': 'B' });
  const release = hold(vault, 'a.md');
  const ses = createDocSession({ vault });
  let text = '';
  const slow = ses.switchTo('a.md', () => text);
  const fast = await ses.switchTo('b.md', () => text);
  text = fast.text;
  release();
  assert.equal((await slow).stale, true);
  assert.deepEqual([ses.state.path, ses.isDirty(text)], ['b.md', false]);
  await ses.save(text);
  assert.equal(vault.store.get('a.md'), 'A');
});

test('text typed while the next note is being read is saved, and keeps the note open when it cannot be', async () => {
  for (const blocked of [false, true]) {
    const vault = fakeVault({ 'x.md': 'X', 'a.md': 'A' });
    const ses = createDocSession({ vault });
    let { text } = await ses.switchTo('x.md', () => '');
    const release = hold(vault, 'a.md');
    const going = ses.switchTo('a.md', () => text);
    await new Promise((resolve) => setTimeout(resolve, 5));
    text = 'X typed';
    if (blocked) vault.store.set('x.md', 'outside');
    release();
    const r = await going;
    assert.equal(r.ok, !blocked);
    assert.equal(vault.store.get('x.md'), blocked ? 'outside' : 'X typed');
    assert.equal(ses.state.path, blocked ? 'x.md' : 'a.md');
    if (blocked) assert.ok(ses.isDirty(text));
  }
});

test('text is not discarded when no recovery copy can be written', async () => {
  const vault = fakeVault({ 'a.md': 'A' });
  const { ses, text } = await openWithEdit(vault);
  vault.keep = async () => ({ ok: false });
  assert.equal((await ses.discard(text)).code, 'backup-failed');
  assert.ok(ses.isDirty(text));
});

test('a deleted file that comes back with the same content is saved again', async () => {
  const v = fakeVault({ 'a.md': 'A\n' });
  const ses = createDocSession({ vault: v });
  ses.commit('a.md', await ses.read('a.md'));
  ses.markDeleted();
  assert.deepEqual(ses.external(await ses.read('a.md'), 'A typed\n'), { kind: 'same', back: true });
  assert.equal((await ses.save('A typed\n')).ok, true);
  assert.equal(v.store.get('a.md'), 'A typed\n');
});

test('a file that cannot be read is marked, until it can be read', async () => {
  const v = fakeVault({});
  const ses = createDocSession({ vault: v });
  ses.commit('b.md', await ses.read('b.md'));
  assert.equal(ses.state.unread, true);
  v.store.set('b.md', 'B\n');
  assert.equal(ses.external(await ses.read('b.md'), '').kind, 'reload');
  assert.equal(ses.state.unread, false);
});

test('copies made while typing share a name until the problem is solved', async () => {
  const v = fakeVault({ 'a.md': 'A\n' });
  const ses = createDocSession({ vault: v });
  ses.commit('a.md', await ses.read('a.md'));
  const collide = async (text) => {
    v.store.set('a.md', `${text} from outside\n`);
    assert.equal((await ses.save(text)).code, 'conflict');
    await ses.backup(text, { typing: true });
    await ses.backup(`${text} more`, { typing: true });
  };
  await collide('one');
  ses.takeDisk();
  await collide('two');
  const [a, b, c, d] = v.drafts;
  assert.ok(a && a === b && c === d && a !== c);
});
