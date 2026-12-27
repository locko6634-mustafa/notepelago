// Every string of the map must have a Turkish entry, and the catalog must hold nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { map } from '../i18n/tr/map.js';

const files = ['./', './ui/', './render/'].flatMap((dir) => readdirSync(new URL(dir, import.meta.url))
  .filter((name) => name.endsWith('.js')).map((name) => new URL(dir + name, import.meta.url)));
const STRING = "'((?:[^'\\\\]|\\\\.)*)'";
const ONE = new RegExp(`\\b(?:t|translate)\\(\\s*${STRING}`, 'g');
const MANY = new RegExp(`\\b(?:n|plural)\\([^']*?,\\s*${STRING},\\s*${STRING}`, 'g');
const keys = new Set();
for (const file of files) {
  const code = readFileSync(file, 'utf8');
  for (const m of code.matchAll(ONE)) keys.add(m[1]);
  for (const m of code.matchAll(MANY)) keys.add(m[2]);
}
const holes = (text) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

test('Turkish catalog: complete, without leftovers, placeholders kept', () => {
  assert.ok(keys.size > 80);
  assert.deepEqual([...keys].filter((key) => !Object.hasOwn(map, key)), []);
  assert.deepEqual(Object.keys(map).filter((key) => !keys.has(key)), []);
  for (const [key, text] of Object.entries(map)) assert.deepEqual(holes(text), holes(key), key);
});
