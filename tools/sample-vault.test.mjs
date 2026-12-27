import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildGraph } from '../js/graph/build.js';
import { fillDates, readSamples, writeSamples } from './sample-vault.mjs';

const TODAY = new Date(2026, 2, 10, 23, 30);
const stem = (p) => p.split('/').pop().replace(/\.md$/, '');
const daysFromToday = (iso) => Math.round((Date.parse(iso) - Date.UTC(2026, 2, 10)) / 864e5);

function parse(note) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(note.text);
  assert.ok(m, `${note.path}: frontmatter`);
  const meta = Object.fromEntries(m[1].split('\n').map((line) => line.split(/:\s*(.*)/s).slice(0, 2)));
  return { ...note, meta, body: m[2], title: /^# (.+)$/m.exec(m[2])?.[1] };
}

function dated(notes) {
  const open = [], done = [], onHold = [];
  for (const { path: file, meta, body } of notes) {
    if (meta.due) {
      const list = meta.status === 'done' ? done : meta.status === 'on-hold' ? onHold : open;
      list.push({ file, days: daysFromToday(meta.due) });
    }
    for (const [, mark, due] of body.matchAll(/^- \[([ x])\] .*📅 (\S+)$/gm)) (mark === 'x' ? done : open).push({ file, days: daysFromToday(due) });
  }
  return { open, done, onHold };
}

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notepelago-samples-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('fillDates: local dates, across months, years and leap days', () => {
  assert.equal(fillDates('{{day+0}} {{day-3}} {{day+5}}', TODAY), '2026-03-10 2026-03-07 2026-03-15');
  assert.equal(fillDates('{{day-1}} {{day+1}}', new Date(2027, 0, 1, 0, 5)), '2026-12-31 2027-01-02');
  assert.equal(fillDates('{{day+1}}', new Date(2028, 1, 28)), '2028-02-29');
});

for (const [language, min, max] of [['en', 95, 110], ['tr', 40, 52]]) {
  const notes = readSamples(language, TODAY).map(parse);
  const names = new Set(notes.map((n) => stem(n.path)));

  test(`${language}: note count, titles, dates, no token left`, () => {
    assert.ok(notes.length >= min && notes.length <= max, `${notes.length} notes`);
    for (const n of notes) {
      assert.equal(n.title, stem(n.path), n.path);
      assert.doesNotMatch(n.text, /\{\{|\}\}/, n.path);
      assert.doesNotMatch(n.text, /[\u2013\u2014\r]/, `${n.path}: dash or CR`);
      const created = daysFromToday(n.meta.created), updated = daysFromToday(n.meta.updated);
      assert.ok(created <= updated && updated <= 0, `${n.path}: ${created} ${updated}`);
    }
  });

  test(`${language}: basenames are unique and valid on every system`, () => {
    assert.equal(new Set(notes.map((n) => stem(n.path).toLowerCase())).size, notes.length);
    for (const n of notes) {
      assert.equal(n.path, n.path.normalize('NFC'));
      assert.doesNotMatch(n.path, /[<>:"\\|?*]/);
    }
  });

  test(`${language}: every note links, every wikilink resolves to another note`, () => {
    for (const n of notes) {
      const links = [...n.body.matchAll(/\[\[([^\]|#]+)[^\]]*\]\]/g)].map((m) => m[1]);
      assert.ok(links.length, `${n.path}: no link`);
      for (const target of links) assert.ok(names.has(target) && target !== stem(n.path), `${n.path} -> ${target}`);
    }
  });

  test(`${language}: tasks due as designed`, () => {
    const { open, done, onHold } = dated(notes);
    const days = open.map((x) => x.days).sort((a, b) => a - b);
    assert.equal(days.length, 8);
    assert.equal(days.filter((d) => d < 0 && d >= -3).length, 2);
    assert.deepEqual(days.slice(2, 4), [0, 1]);
    assert.ok(days.slice(4, 7).every((d) => d >= 3 && d <= 14), String(days));
    assert.equal(days[7], 40);
    assert.equal(done.length, 2);
    assert.equal(onHold.length, 1);
    assert.ok(onHold[0].days < 0);
  });

  test(`${language}: islands differ in size and three lie in fog`, () => {
    const islands = new Map();
    for (const n of notes) {
      const key = n.path.split('/').slice(0, -1).join('/');
      if (!key) continue;
      const island = islands.get(key) ?? { size: 0, latest: -Infinity };
      islands.set(key, { size: island.size + 1, latest: Math.max(island.latest, daysFromToday(n.meta.updated)) });
    }
    const all = [...islands.values()];
    assert.ok(all.length >= 12 && all.length <= 14, `${all.length} islands`);
    assert.equal(all.filter((i) => i.latest <= -100 && i.latest >= -250).length, 3);
    assert.equal(all.filter((i) => i.latest < -60).length, 3);
    assert.ok(all.some((i) => i.latest === 0));
    assert.equal(Math.min(...all.map((i) => i.size)), 1);
  });

  test(`${language}: the map keeps every folder an island and leaves root notes loose`, () => {
    const files = notes.map(({ path: file, text }) => ({ path: file, text, modified: '2026-03-10' }));
    const graph = buildGraph({ files, vault: 'samples', language, now: TODAY });
    for (const topic of graph.topics) {
      const inside = notes.filter((n) => n.path.split('/').slice(0, -1).join('/') === (topic.folder ?? ''));
      assert.equal(topic.pages, inside.length, topic.key);
    }
    assert.equal(graph.tasks.filter((x) => !x.shelved).length, 8);
    assert.equal(graph.tasks.filter((x) => x.shelved).length, 1);
  });
}

test('writeSamples: fills an empty folder, refuses a used one', (t) => {
  const dir = tempDir(t);
  const count = writeSamples(dir, 'tr', TODAY);
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.md'));
  assert.equal(files.length, count);
  assert.throws(() => writeSamples(dir, 'en', TODAY), /not empty/);
  assert.equal(fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.md')).length, count);
  assert.throws(() => readSamples('../..'), /No sample notes/);
});

test('CLI: writes the chosen language, exits 1 on a used folder or a bad language', (t) => {
  const dir = path.join(tempDir(t), 'new folder');
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./sample-vault.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  assert.equal(run(dir, '--lang', 'xx').status, 1);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(run('--lang', 'tr', dir).status, 0);
  assert.ok(fs.existsSync(path.join(dir, 'Bahçe')));
  assert.equal(run(dir).status, 1);
});
