import test from 'node:test';
import assert from 'node:assert/strict';
import { createLinkIndex } from './links.js';
import { createLinkRewriter, mapOutsideCode } from './link-rewrite.js';

const rewrite = (files, moves, from, text) => createLinkRewriter(files, new Map(Object.entries(moves)))(text, from);

test('resolve: path, folder of the note, then the shortest match', () => {
  const ix = createLinkIndex(['long-folder/Plan.md', 'a/b/Plan.md', 'x/n.md', 'x/pic.png', 'q.md']);
  assert.equal(ix.resolve('Plan', 'x/n.md'), 'a/b/Plan.md');
  assert.equal(ix.resolve('Plan', 'long-folder/z.md'), 'long-folder/Plan.md');
  assert.equal(ix.resolve('b/plan.md', 'x/n.md'), 'a/b/Plan.md');
  assert.equal(ix.resolve('../q', 'x/n.md'), 'q.md');
  assert.equal(ix.resolve('pic.png', 'q.md'), 'x/pic.png');
  assert.equal(ix.resolve('caf\u0065\u0301', ''), null);
  ix.add('café.md');
  assert.equal(ix.resolve('caf\u0065\u0301', ''), 'café.md');
  ix.remove('café.md');
  assert.equal(ix.resolve('café', ''), null);
});

test('rename: a link to another note with the same name stays', () => {
  const files = ['long-folder/Plan.md', 'a/b/Plan.md', 'x/n.md'];
  assert.equal(rewrite(files, { 'long-folder/Plan.md': 'long-folder/New.md' }, 'x/n.md', '[[Plan]]'), null);
  assert.equal(rewrite(files, { 'a/b/Plan.md': 'a/b/New.md' }, 'x/n.md', '[[Plan#Top|the plan]]'), '[[New#Top|the plan]]');
});

test('rename: a new name that hides another note makes that link longer', () => {
  assert.equal(rewrite(['a.md', 'deep/target.md', 'n.md'], { 'a.md': 'target.md' }, 'n.md', '[[target]] [[a]]'),
    '[[deep/target]] [[target]]');
});

test('rename: Markdown links, encoded and relative', () => {
  const files = ['D.md', 'n.md', 'sub/m.md', 'pics/a b.png'];
  assert.equal(rewrite(files, { 'D.md': 'My (new) D.md' }, 'n.md', 'x [D](D.md#top) ![d](D.md "t") [w](https://e.org/D.md) [h](#D)'),
    'x [D](My%20%28new%29%20D.md#top) ![d](My%20%28new%29%20D.md "t") [w](https://e.org/D.md) [h](#D)');
  assert.equal(rewrite(files, { 'D.md': 'sub/E.md' }, 'sub/m.md', '[D](../D.md) [[../D]]\n\n[ref]: ../D.md'),
    '[D](E.md) [[E]]\n\n[ref]: E.md');
  assert.equal(rewrite(files, { 'pics/a b.png': 'pics/c d.png' }, 'n.md', '![](pics/a%20b.png) ![](<pics/a b.png>) ![[a b.png]]'),
    '![](pics/c%20d.png) ![](<pics/c d.png>) ![[c d.png]]');
});

test('rename: footnotes and text after a name in brackets are not links', () => {
  const text = '[^1]: Source says so.\n[Ada]: Source comes tomorrow.\n[Bo]: Source\n[c]: Source.md "title"\n';
  assert.equal(rewrite(['Source.md', 'n.md'], { 'Source.md': 'New name.md' }, 'n.md', text),
    text.replace('Source.md', 'New%20name.md'));
});

test('move: the note that moves keeps its own relative links', () => {
  const files = ['a/n.md', 'a/k.md', 'a/pic.png', 'z.md'];
  assert.equal(rewrite(files, { 'a/n.md': 'b/c/n.md' }, 'a/n.md', '[k](k.md) ![](./pic.png) [[k]] [z](../z.md)'),
    '[k](../../a/k.md) ![](../../a/pic.png) [[k]] [z](../../z.md)');
});

test('code is left alone, text around it is not', () => {
  const seen = (text) => { const out = []; const same = mapOutsideCode(text, (s) => { out.push(s); return s; }); assert.equal(same, text); return out.join(''); };
  for (const [text, found] of [
    ['```code``` then [[a]]\n\n[[b]]', ['a', 'b']],
    ['> ```\n> [[a]]\n> ```\n> [[b]]', ['b']],
    ['> ```\n> [[a]]\n\n[[b]]', ['b']],
    ['text\n\n    [[a]]\n\n[[b]]', ['b']],
    ['- item\n\n    [[a]]', ['a']],
    ['one `two\n[[a]]` [[b]]', ['b']],
    ['a ` b\n\n[[a]] ` c', ['a']],
    ['- ```\n  [[a]]\n  ```\n- [[b]]\r\n', ['b']],
    ['```\n> ```\n[[a]]\n```\n\n[[b]]', ['b']],
    ['```\n    ```\n[[a]]\n```\n\n[[b]]', ['b']],
    ['para\n\n    ```\n    x\n\nthen [[b]]', ['b']],
    ['# a ` b\ntext [[b]] ` c', ['b']],
    ['[^1]: note\n\n    more [[a]]\n\nend\n\n    [[b]]', ['a']],
    ['---\n# comment\n    - "[[a]]"\n---\n[[b]]', ['a', 'b']],
    ['\ufeff```\n[[a]]\n```\n[[b]]', ['b']],
    ['---\n\n    [[a]]\n\n[[b]]', ['b']],
    ['- > ```\n  > [[a]]\n  > ```\n  > [[b]]', ['b']],
    ['one\rtwo\r\n```\r[[a]]\r```\r[[b]]', ['b']],
  ]) assert.deepEqual([...seen(text).matchAll(/\[\[(\w)\]\]/g)].map((m) => m[1]), found, text);
});

test('a hostile note is handled in reasonable time', () => {
  const run = createLinkRewriter(['a.md'], new Map([['a.md', 'b.md']]));
  const t0 = performance.now();
  for (const s of ['[', '[[a', '](', '](a(', '`', '``` `', '> ', '[a]:']) run(s.repeat(50000), 'n.md');
  assert.ok(performance.now() - t0 < 8000);
});
