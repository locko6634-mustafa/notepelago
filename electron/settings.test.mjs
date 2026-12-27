// settings.json written by hand or damaged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { createSettings } = createRequire(import.meta.url)('./settings.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notepelago-settings-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let count = 0;
const open = (text) => {
  const file = path.join(dir, `${count += 1}.json`);
  fs.writeFileSync(file, text);
  return createSettings(file);
};

test('a byte order mark is fine; values of the wrong type are ignored', () => {
  const s = open('\ufeff{"vaultPath":"/notes","mapRules":{"labels":{}},"fontSize":"big","workspace":{"expanded":3}}');
  assert.deepEqual(s.get(), { ok: true, vaultPath: '/notes', mapRules: { labels: {} } });
});

test('a damaged file is set aside', () => {
  const s = open('{ broken');
  assert.deepEqual(s.get(), { ok: true });
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith('.broken')).length, 1);
});

test('the page cannot choose the folder or the rules', () => {
  const s = open('{}');
  for (const patch of [{ vaultPath: '/x' }, { mapRules: {} }, { __proto__: null, constructor: 1 }]) assert.equal(s.setFromRenderer(patch).code, 'invalid');
});
