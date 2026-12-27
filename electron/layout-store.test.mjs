import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import layoutStore from './layout-store.js';

function store(t, root = 'C:/notes') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'layout.json');
  return { dir, file, open: (r = root) => layoutStore.createLayoutStore(file, r) };
}

test('a layout is written and read back; each vault has its own', (t) => {
  const { open, dir } = store(t);
  assert.deepEqual(open().get(), { ok: true, layout: null });
  assert.equal(open().set({ v: 1, islands: { a: { x: 1 } } }).ok, true);
  assert.equal(open('D:/other').set({ v: 1, islands: {} }).ok, true);
  assert.deepEqual(open().get().layout, { v: 1, islands: { a: { x: 1 } } });
  assert.deepEqual(open('D:/other').get().layout, { v: 1, islands: {} });
  assert.equal(open('toString').get().layout, null);
  assert.deepEqual(fs.readdirSync(dir), ['layout.json']);
});

test('a broken file is set aside, not deleted; a new one can be written', (t) => {
  const { open, file, dir } = store(t);
  for (const bad of ['{"vaults":', '[]', '{"vaults":[]}', '']) {
    fs.writeFileSync(file, bad);
    assert.deepEqual(open().get(), { ok: true, layout: null });
    assert.equal(fs.readFileSync(path.join(dir, 'layout.broken.json'), 'utf8'), bad);
  }
  assert.equal(open().set({ v: 1 }).ok, true);
  assert.deepEqual(open().get().layout, { v: 1 });
});

test('an invalid layout is not written', (t) => {
  const { open, file } = store(t);
  for (const bad of [null, [], 'x', 3, undefined]) assert.equal(open().set(bad).code, 'invalid');
  assert.equal(fs.existsSync(file), false);
});
