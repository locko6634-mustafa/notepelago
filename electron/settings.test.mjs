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

test('tabs and folder names belong to one notes folder, the rest is common', () => {
  const s = open('{"vaultPath":"/a","fontSize":18,"bookmarks":["old.md"],"workspace":{"tabs":["old.md"]}}');
  s.useFolder('a');
  assert.deepEqual(s.get().bookmarks, ['old.md']);
  s.setFromRenderer({ dailyFolder: 'log', fontSize: 20 });
  s.useFolder('b', { dailyFolder: 'journal', templatesFolder: 7 });
  assert.deepEqual(s.get(), { ok: true, vaultPath: '/a', fontSize: 20, dailyFolder: 'journal' });
  s.setFromRenderer({ workspace: { tabs: ['new.md'] }, dailyFolder: 'mine' });
  assert.equal(s.get().dailyFolder, 'mine');
  s.setFromRenderer({ dailyFolder: null });
  assert.equal(s.get().dailyFolder, 'journal');
  s.useFolder('a');
  assert.deepEqual([s.get().workspace, s.get().dailyFolder, s.get().fontSize], [{ tabs: ['old.md'] }, 'log', 20]);
  assert.equal(s.setFromRenderer({ folders: {} }).code, 'invalid');
});

test('the folders used longest ago are forgotten first', () => {
  const s = open('{}');
  for (let i = 0; i < 40; i += 1) {
    s.useFolder(`f${i}`);
    s.setFromRenderer({ dailyFolder: `d${i}` });
  }
  s.useFolder('f5');
  assert.equal(s.get().dailyFolder, undefined);
  s.useFolder('f39');
  assert.equal(s.get().dailyFolder, 'd39');
  s.useFolder('f11');
  assert.equal(s.get().dailyFolder, 'd11');
});

test('daily note and template folders of an Obsidian vault are used', () => {
  const { obsidianDefaults } = createRequire(import.meta.url)('./folders.js');
  const root = fs.mkdtempSync(path.join(dir, 'vault-'));
  assert.deepEqual(obsidianDefaults(root), {});
  fs.mkdirSync(path.join(root, '.obsidian'));
  const write = (name, value) => fs.writeFileSync(path.join(root, '.obsidian', name), JSON.stringify(value));
  write('daily-notes.json', { folder: '/Journal/', format: 'YYYY-MM-DD', template: 'Meta/Day' });
  write('templates.json', { folder: 'Meta' });
  write('app.json', { newFileLocation: 'folder', newFileFolderPath: 'Inbox' });
  assert.deepEqual(obsidianDefaults(root), { dailyFolder: 'Journal', dailyFormat: 'YYYY-MM-DD', dailyTemplate: 'Meta/Day.md', templatesFolder: 'Meta', newNoteFolder: 'Inbox' });
  write('daily-notes.json', { folder: '../outside', format: 'dddd, MMMM Do YYYY' });
  write('app.json', { newFileLocation: 'root', newFileFolderPath: 'Inbox' });
  assert.deepEqual(obsidianDefaults(root), { templatesFolder: 'Meta' });
  fs.writeFileSync(path.join(root, '.obsidian', 'templates.json'), 'null');
  assert.deepEqual(obsidianDefaults(root), {});
});

test('values of version 1.0 go to the folder they were made for, also when another one opens first', () => {
  const s = open('{"vaultPath":"/x","dailyFolder":"log","bookmarks":["x.md"]}');
  s.useFolder('y', {}, 'x');
  assert.deepEqual(s.get(), { ok: true, vaultPath: '/x' });
  s.set({ vaultPath: '/y' });
  s.useFolder('x', {}, 'y');
  assert.deepEqual([s.get().dailyFolder, s.get().bookmarks], ['log', ['x.md']]);
});
