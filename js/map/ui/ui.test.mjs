import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createModel } from '../model.js';
import { createSearch } from './search.js';

// The open MessageChannel in util.js keeps Node alive; without it util.js falls back to a timer.
delete globalThis.MessageChannel;
const { newNoteFile } = await import('./note-file.js');

const model = createModel({
  today: '2026-12-27',
  topics: [{ key: 'isik', label: 'Işık', folder: 'projects/Isik' }, { key: 'loose', label: '', folder: null }],
  pages: [
    { id: 'projects/Isik/IŞIK planı', title: 'IŞIK planı', topic: 'isik', updated: '2026-12-20' },
    { id: 'a', title: 'Çanta', topic: 'loose', excerpt: 'ışıklı ve ağır', updated: '2026-12-01' },
    { id: 'b', title: 'Defter', topic: 'loose', ideas: [{ title: 'Işığı ölç' }], tags: ['ev/bahçe', 'evrak'], aliases: ['Günce'] },
    { id: 'log/r', title: 'Işık kaydı', auto: true, created: '2026-12-02' },
  ],
});

test('search folds Turkish letters, titles come first, section headings are reported', () => {
  const s = createSearch(model);
  assert.deepEqual(s.findNotes('isik').map((x) => x.note.id), ['projects/Isik/IŞIK planı', 'a']);
  assert.deepEqual(s.findNotes('CANTA agir').map((x) => x.note.id), ['a']);
  assert.equal(s.findNotes('isigi')[0].heading, 'Işığı ölç');
  assert.deepEqual(s.findNotes('  '), []);
  assert.deepEqual(s.findRecords('ışık').map((r) => r.id), ['log/r']);
  assert.equal(s.findRecords('').length, 1);
});

test('tags and other names are found; a tag matches itself and the tags below it', () => {
  const s = createSearch(model);
  const ids = (q) => s.findNotes(q).map((x) => x.note.id);
  assert.deepEqual(ids('#ev/BAHCE'), ['b']);
  assert.deepEqual(ids('#ev'), ['b']);
  assert.deepEqual(ids('#evra'), []);
  assert.deepEqual(ids('#'), []);
  assert.deepEqual(ids('gunce'), ['b']);
  assert.deepEqual(ids('bahce defter'), ['b']);
});

test('the start of a topic name beats a match in the middle of a title word', () => {
  const m = createModel({
    topics: [{ key: 'ari', label: 'Arı', folder: 'Arı' }, { key: 'x', label: 'X', folder: 'X' }],
    pages: [{ id: '1', title: 'Yarın', topic: 'x' }, { id: '2', title: 'Kovan', topic: 'ari' }],
  });
  assert.deepEqual(createSearch(m).findNotes('arı').map((x) => x.note.id), ['2', '1']);
});

test('a topic with a folder gets the note there, without a topic field', () => {
  const file = newNoteFile('Lamp: 2/3 "trial"', model.topicByKey.get('isik'), { folder: 'inbox' });
  assert.equal(file.path, 'projects/Isik/Lamp 2 3 trial.md');
  assert.equal(file.content, '# Lamp: 2/3 "trial"\n\n');
});

test('a topic without a folder: default folder and topic field', () => {
  const topic = { key: 'garden-work', label: 'Garden Work', folder: null };
  assert.equal(newNoteFile('Seeds', topic, { folder: 'inbox/' }).path, 'inbox/Seeds.md');
  assert.ok(newNoteFile('Seeds', topic).content.startsWith('---\nisland: "Garden Work"\n---\n# Seeds'));
  assert.ok(newNoteFile('Seeds', topic, { field: 'konu' }).content.startsWith('---\nkonu: "Garden Work"\n'));
  assert.ok(newNoteFile('Seeds', { ...topic, label: 'Garden "Work"' }).content.startsWith('---\nisland: "garden-work"\n'));
  assert.equal(newNoteFile('Seeds', model.topicByKey.get('loose')).content, '# Seeds\n\n');
});

test('null when no file name is left; a long name is cut without half an emoji', () => {
  const loose = model.topicByKey.get('loose');
  assert.equal(newNoteFile(' ??? ', loose), null);
  const { path } = newNoteFile(`${'a'.repeat(119)}😀b`, loose);
  assert.equal(path, `${'a'.repeat(119)}.md`);
});
