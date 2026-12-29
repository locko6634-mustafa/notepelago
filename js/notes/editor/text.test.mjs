import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeContent, encodeContent, parseFrontmatter, parseSimpleYaml, setTaskAtLine, cycleTaskLine,
  parseWikilinkInner, findWikilinks, linkAt, extractOutline, sectionByHeading, blockById,
    countWords, countChars, fuzzyScore, fuzzyFilter, extractFootnotes, detectIndentUnit, normHeading,
  startOffset, appendTask,
  } from './text.js';

const roundtrip = (raw) => {
  const { text, format } = decodeContent(raw);
  return encodeContent(text, format);
};

test('an LF file survives the round trip byte for byte', () => {
  for (const raw of ['', 'a', 'a\n', 'a\nb', 'a\nb\n\n', '\n']) assert.equal(roundtrip(raw), raw);
  assert.deepEqual(decodeContent('a\nb').format, { bom: false, eol: 'lf' });
});

test('CRLF is detected, LF inside, CRLF again on save', () => {
  const raw = 'x\r\ny\r\n';
  const d = decodeContent(raw);
  assert.equal(d.text, 'x\ny\n');
  assert.equal(d.format.eol, 'crlf');
  assert.equal(encodeContent(d.text, d.format), raw);
  assert.equal(encodeContent(d.text + 'z\n', d.format), 'x\r\ny\r\nz\r\n');
  assert.equal(roundtrip('no final newline\r\nşğı end'), 'no final newline\r\nşğı end');
});

test('the BOM is kept and does not show in the text', () => {
  const raw = '\uFEFF# Heading\r\ntext';
  const d = decodeContent(raw);
  assert.equal(d.format.bom, true);
  assert.equal(d.text, '# Heading\ntext');
  assert.equal(encodeContent(d.text, d.format), raw);
});

test('mixed line endings stay as they are', () => {
  const raw = 'a\r\nb\nc\rd';
  const d = decodeContent(raw);
  assert.equal(d.format.eol, 'mixed');
  assert.equal(d.text, raw);
  assert.equal(encodeContent(d.text, d.format), raw);
});

test('frontmatter: JSON, YAML, unclosed, CRLF', () => {
  const j = parseFrontmatter('---\n{"title":"A","tags":["x"]}\n---\nbody ö');
  assert.equal(j.kind, 'json');
  assert.deepEqual(j.data, { title: 'A', tags: ['x'] });
  assert.equal(j.endLine, 2);
  assert.equal('---\n{"title":"A","tags":["x"]}\n---\nbody ö'.slice(j.bodyStart), 'body ö');
  const y = parseFrontmatter('---\ntitle: Hello\ntags: [a, b]\naliases:\n  - X\n  - "Y"\ndone: true\nn: 3\n---\n');
  assert.equal(y.kind, 'yaml');
  assert.deepEqual(y.data, { title: 'Hello', tags: ['a', 'b'], aliases: ['X', 'Y'], done: true, n: 3 });
  assert.equal(parseFrontmatter('---\nunclosed\n'), null);
  assert.equal(parseFrontmatter('text\n---\n'), null);
  assert.equal(parseFrontmatter('---\n---\n').kind, 'empty');
  assert.equal(parseSimpleYaml('{broken json'), null);
});

test('a task box changes on its line and nothing else changes', () => {
  const t = 'a\n- [ ] one\n  * [x] two\n3. [ ] three ü\n- not one';
  assert.equal(setTaskAtLine(t, 1, true), 'a\n- [x] one\n  * [x] two\n3. [ ] three ü\n- not one');
  assert.equal(setTaskAtLine(t, 2, false), 'a\n- [ ] one\n  * [ ] two\n3. [ ] three ü\n- not one');
  assert.equal(setTaskAtLine(t, 3, true), 'a\n- [ ] one\n  * [x] two\n3. [x] three ü\n- not one');
  assert.equal(setTaskAtLine(t, 4, true), t);
  assert.equal(setTaskAtLine(t, 99, true), t);
  assert.equal(cycleTaskLine('- [ ] x'), '- [x] x');
  assert.equal(cycleTaskLine('  - [x] x'), '  - [ ] x');
  assert.equal(cycleTaskLine('- x'), '- [ ] x');
  assert.equal(cycleTaskLine('  plain'), '  - [ ] plain');
});

test('wikilink parsing', () => {
  assert.deepEqual(parseWikilinkInner('folder/Note#Heading|Alias'), { target: 'folder/Note', heading: 'Heading', alias: 'Alias', blockId: null });
  assert.deepEqual(parseWikilinkInner('#Local'), { target: '', heading: 'Local', alias: null, blockId: null });
  assert.deepEqual(parseWikilinkInner('Note#^abc'), { target: 'Note', heading: null, alias: null, blockId: 'abc' });
  const l = findWikilinks('x [[A]] and ![[B#c]] [[ broken');
  assert.equal(l.length, 2);
  assert.equal(l[1].embed, true);
  assert.equal(l[1].heading, 'c');
  assert.equal(linkAt('see  [[Target|name]] after', 8).target, 'Target');
  assert.equal(linkAt('see [x](https://a.b/c) end', 10).url, 'https://a.b/c');
  assert.equal(linkAt('raw https://ö.com/x text', 6).url, 'https://ö.com/x');
  assert.equal(linkAt('none here', 2), null);
});

test('outline: ATX and setext, without code and frontmatter', () => {
  const t = '---\n{"a":1}\n---\n# One\ntext\n```\n# code\n```\n## Two **bold** ##\nSub\n---\nSetext\n===\n####### too many';
  assert.deepEqual(extractOutline(t), [
    { level: 1, text: 'One', line: 3 },
    { level: 2, text: 'Two bold', line: 8 },
    { level: 2, text: 'Sub', line: 9 },
    { level: 1, text: 'Setext', line: 11 },
  ]);
  assert.deepEqual(extractOutline('- list\n---'), []);
});

test('sections and block ids', () => {
  const t = '# A\nx\n## B\ny\n### C\nz\n## D\nw';
  assert.equal(sectionByHeading(t, 'b').text, '## B\ny\n### C\nz');
  assert.equal(sectionByHeading(t, 'missing'), null);
  assert.equal(blockById('a\n\none\ntwo ^k1\n\nc', 'k1').text, 'one\ntwo');
});

test('word and character counts', () => {
  assert.equal(countWords('---\n{"title":"many words here"}\n---\nHello world, this is-one 42.'), 5);
  assert.equal(countWords(''), 0);
  assert.equal(countWords('- [ ] **bold** `code` ---'), 2);
  assert.equal(countChars('ab\ncd'), 4);
});

test('fuzzy matching ignores case and accents, Turkish letters included', () => {
  assert.equal(normHeading('  Şişli İÇİ   Ağaç '), 'sisli ici agac');
  assert.ok(fuzzyScore('sisli', 'Şişli notları') > 0);
  assert.ok(fuzzyScore('ıı', 'II') >= 0);
  assert.equal(fuzzyScore('xyz', 'abc'), -1);
  const r = fuzzyFilter('rp', ['Grup', 'Repair Plan', 'roman'], (x) => x).map((x) => x.item);
  assert.equal(r[0], 'Repair Plan');
  assert.ok(!r.includes('roman'));
  const n = fuzzyFilter('exam', [{ t: 'Tests', a: ['Éxam results'] }, { t: 'Other', a: [] }], (x) => [x.t, ...x.a]);
  assert.equal(n.length, 1);
});

test('footnote definitions are taken out and the line count stays', () => {
  const src = 'Text[^1] and[^note].\n\n[^1]: First\n[^note]: Second\n    continued\n```\n[^k]: code\n```';
  const r = extractFootnotes(src);
  assert.equal(r.text.split('\n').length, src.split('\n').length);
  assert.equal(r.defs.get('1').text, 'First');
  assert.equal(r.defs.get('note').text, 'Second\ncontinued');
  assert.ok(!r.defs.has('k'));
  assert.ok(r.text.includes('[^k]: code'));
});

test('the indent unit is detected', () => {
  assert.equal(detectIndentUnit('- a\n\t- b'), '\t');
  assert.equal(detectIndentUnit('- a\n  - b\n    - c'), '  ');
  assert.equal(detectIndentUnit('plain'), '\t');
});

test('smallest change', async () => {
  const { diffRange } = await import('./text.js');
  assert.equal(diffRange('same', 'same'), null);
  const apply = (a, d) => a.slice(0, d.from) + d.insert + a.slice(d.to);
  for (const [a, b] of [['abc', 'abXc'], ['abc', 'c'], ['', 'new'], ['old', ''], ['aaaa', 'aa'], ['x\ny\nz', 'x\nY\nz']]) {
    assert.equal(apply(a, diffRange(a, b)), b);
  }
  assert.deepEqual(diffRange('x\ny\nz', 'x\nY\nz'), { from: 2, to: 3, insert: 'Y' });
});

test('writing starts below the properties and the title', () => {
  const at = (text) => `${text.slice(0, startOffset(text))}|${text.slice(startOffset(text))}`;
  assert.equal(at('# My idea\n\n'), '# My idea\n\n|');
  assert.equal(at('---\nisland: "Garden"\n---\n# Seeds\n\n'), '---\nisland: "Garden"\n---\n# Seeds\n\n|');
  assert.equal(at('---\ntags: [a]\n---\n\n# Seeds\n\nSow in May.\n'), '---\ntags: [a]\n---\n\n# Seeds\n\n|Sow in May.\n');
  assert.equal(at('No title here\n'), '|No title here\n');
  assert.equal(at('# Only a title'), '# Only a title|');
  assert.equal(at('---\na: b\n---'), '---\na: b\n---|');
  assert.equal(at('# One\n# Two\n'), '# One\n|# Two\n');
  assert.equal(at(''), '|');
});

test('a task goes to the end of the note and nothing else changes', () => {
  assert.equal(appendTask('', 'Call  Ada ', '2026-12-30'), '- [ ] Call Ada 📅 2026-12-30\n');
  assert.equal(appendTask('# A\n\ntext', 'b', ''), '# A\n\ntext\n\n- [ ] b\n');
  assert.equal(appendTask('- [ ] a\n', 'b', ''), '- [ ] a\n- [ ] b\n');
  assert.equal(appendTask('text  \n\n\n', 'b', ''), 'text  \n\n\n- [ ] b\n');
});

test('a task goes before a code block that is never closed; a box is found after a single \\r', () => {
  assert.equal(appendTask('# A\n\n```js\nx', 'b', ''), '# A\n\n- [ ] b\n\n```js\nx');
  assert.equal(appendTask('```\nx\n```\n', 'b', ''), '```\nx\n```\n\n- [ ] b\n');
  assert.equal(setTaskAtLine('a\rb\n- [ ] one\r\n- [ ] two', 2, true), 'a\rb\n- [x] one\r\n- [ ] two');
});
