// Every string of the notes workspace must have a Turkish entry, and the catalog must hold nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { notes } from '../i18n/tr/notes.js';

const files = readdirSync(new URL('./', import.meta.url), { recursive: true })
  .map((name) => name.replaceAll('\\', '/'))
  .filter((name) => name.endsWith('.js') && name !== 'core/mock-vault.js');
const STRING = "'((?:[^'\\\\]|\\\\.)*)'";
const ONE = new RegExp(`(?<![\\w.$])tr?\\(\\s*${STRING}`, 'g');
const MANY = new RegExp(`(?<![\\w.$])n\\([^']*?,\\s*${STRING},\\s*${STRING}`, 'g');
const PHRASES = /phrases\.of\(Object\.fromEntries\(\[([^\]]+)\]/; // CodeMirror's own strings
const keys = new Set();
for (const file of files) {
  const code = readFileSync(new URL(file, import.meta.url), 'utf8');
  for (const m of code.matchAll(ONE)) keys.add(m[1]);
  for (const m of code.matchAll(MANY)) keys.add(m[2]);
  for (const m of (PHRASES.exec(code)?.[1] ?? '').matchAll(new RegExp(STRING, 'g'))) keys.add(m[1]);
}
const holes = (text) => [...text.matchAll(/\{\w+\}|\$/g)].map((m) => m[0]).sort();

test('Turkish catalog: complete, without leftovers, placeholders kept', () => {
  assert.ok(keys.size > 300);
  assert.deepEqual([...keys].filter((key) => !Object.hasOwn(notes, key)), []);
  assert.deepEqual(Object.keys(notes).filter((key) => !keys.has(key)), []);
  for (const [key, text] of Object.entries(notes)) assert.deepEqual([...new Set(holes(text))], [...new Set(holes(key))], key);
});
