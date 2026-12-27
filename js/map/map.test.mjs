// Map computations: do islands and houses keep their place, does broken data do harm?
import test from 'node:test';
import assert from 'node:assert/strict';
import { ageOf, createModel, shorten, taskWhen } from './model.js';
import { cleanLayout, radiusFor } from './layout.js';
import { createWorld, heightAt } from './world.js';

const TODAY = '2026-03-10';
const page = (id, topic, extra = {}) => ({ id, path: `${id}.md`, title: id, topic, updated: '2026-03-01', created: '2026-02-01', excerpt: '', ideas: [], ...extra });
/** { topic: number of notes } → graph; every note links to the first one of its topic, topics are linked in a chain */
function graph(counts, extra = {}) {
  const pages = [];
  const links = [];
  let last = null;
  for (const [topic, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i += 1) {
      pages.push(page(`${topic}/${i}`, topic));
      if (i) links.push({ source: `${topic}/${i}`, target: `${topic}/0` });
    }
    if (last) for (let i = 0; i < 2; i += 1) links.push({ source: `${topic}/${i % n}`, target: `${last}/${i}` });
    last = topic;
  }
  return { today: TODAY, pages, links, topics: Object.keys(counts).map((key) => ({ key, label: key.toUpperCase() })), ...extra };
}
const inputOf = (g, layout) => {
  const m = createModel(g);
  return { today: m.today, layout, links: m.links, topics: m.topics.map((t) => ({ key: t.key, middle: t.middle, notes: t.notes.map(({ id, age, links }) => ({ id, age, links })) })) };
};
const COUNTS = { a: 12, b: 7, c: 4, loose: 9, d: 2 };
const run = (g, layout, world) => {
  const islands = new Map();
  const result = (world ?? createWorld({ onIsland: (i) => islands.set(i.key, i) }))(inputOf(g, layout));
  return { ...result, islands };
};
const spot = ({ x, z }) => [x, z];
function assertStable(before, after, topics = Object.keys(before.layout.islands)) {
  for (const k of topics) assert.deepEqual(spot(after.layout.islands[k]), spot(before.layout.islands[k]), `island ${k}`);
  // the spot of a deleted note is kept too; the fourth field is only the day it went missing
  for (const [id, p] of Object.entries(before.layout.houses)) if (topics.includes(p[2])) assert.deepEqual(after.layout.houses[id]?.slice(0, 3), p.slice(0, 3), `house ${id}`);
}

const base = run(graph(COUNTS));

test('layout: same input, same world; saving and loading changes nothing', () => {
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(run(graph(COUNTS)).layout, base.layout);
  const again = run(graph(COUNTS), plain(base.layout));
  assert.deepEqual(plain(again.layout), plain(base.layout));
  for (const [k, i] of again.islands) assert.deepEqual(i.houses, base.islands.get(k).houses);
});

test('layout: houses stand on land, islands do not overlap', () => {
  for (const i of base.islands.values()) {
    for (let h = 0; h < i.houses.length; h += 4) assert.ok(i.houses[h + 1] > 0.3 && heightAt(i, i.houses[h], i.houses[h + 2]) > 0.3);
  }
  const all = Object.values(base.layout.islands);
  all.forEach((a, n) => all.slice(n + 1).forEach((b) => assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > a.reserve + b.reserve)));
});

test('stability: more notes, a new topic, deletions and three times the notes move no island or house', () => {
  const plus = Object.fromEntries(Object.entries(COUNTS).map(([k, n]) => [k, n + 1]));
  assertStable(base, run(graph(plus), base.layout));
  assertStable(base, run(graph({ ...COUNTS, fresh: 5 }), base.layout));
  assertStable(base, run(graph({ ...COUNTS, a: 9 }), base.layout));
  assertStable(base, run(graph(Object.fromEntries(Object.entries(COUNTS).map(([k, n]) => [k, n * 3]))), base.layout));
});

test('a growing island keeps its arrangement: houses spread from the centre by the same factor', () => {
  const grown = run(graph({ ...COUNTS, a: 13 }), base.layout);
  const k = grown.layout.islands.a.r / base.layout.islands.a.r;
  assert.ok(k > 1);
  const place = (r, id) => {
    const i = r.islands.get('a');
    const h = i.noteIds.indexOf(id) * 4;
    return [i.houses[h] - i.x, i.houses[h + 2] - i.z];
  };
  for (let n = 0; n < 12; n += 1) {
    const [x, z] = place(base, `a/${n}`);
    const [x2, z2] = place(grown, `a/${n}`);
    assert.ok(Math.hypot(x2 - x * k, z2 - z * k) < 0.01, `house a/${n}`);
  }
  for (const key of ['b', 'c', 'd', 'loose']) assert.deepEqual(grown.islands.get(key).houses, base.islands.get(key).houses);
});

test('a note missing for a while returns to its spot; nobody else gets it, and it is freed after 90 days', () => {
  const lone = run(graph({ ...COUNTS, a: 10 }), base.layout);
  assert.deepEqual(run(graph(COUNTS), lone.layout).layout.houses, base.layout.houses);
  const empty = run(graph({}), base.layout);
  assert.deepEqual(run(graph(COUNTS), JSON.parse(JSON.stringify(empty.layout))).layout.houses, base.layout.houses);
  const swap = graph({ ...COUNTS, a: 10 });
  swap.pages.push(page('a/new1', 'a'), page('a/new2', 'a'), page('a/new3', 'a'));
  const back = run(graph({ ...COUNTS, a: 12 }), run(swap, base.layout).layout);
  assert.deepEqual(back.layout.houses['a/11'], base.layout.houses['a/11']);
  assert.equal(run(graph({ ...COUNTS, a: 10 }, { today: '2026-07-10' }), lone.layout).layout.houses['a/11'], undefined);
});

test('notes moved to a subfolder stay in place', () => {
  const g = JSON.parse(JSON.stringify(graph(COUNTS)).replaceAll('"b/3"', '"b/sub/3"').replaceAll('"b/4"', '"b/sub/4"'));
  const { houses } = run(g, base.layout).layout;
  assert.deepEqual([houses['b/sub/3'], houses['b/sub/4']], [base.layout.houses['b/3'], base.layout.houses['b/4']]);
});

test('an island never shrinks; a topic missing for a while returns, its place is freed after 90 days', () => {
  const few = run(graph({ ...COUNTS, a: 2 }), base.layout);
  assert.equal(few.layout.islands.a.r, radiusFor(12));
  const { d, ...rest } = COUNTS;
  const gone = run(graph(rest), base.layout);
  assert.deepEqual(gone.layout.islands.d, base.layout.islands.d);
  assert.equal(run(graph(rest, { today: '2026-07-10' }), base.layout).layout.islands.d, undefined);
});

test('a renamed note keeps its house', () => {
  const g = JSON.parse(JSON.stringify(graph(COUNTS)).replaceAll('"b/3"', '"b/new name"').replaceAll('b/3.md', 'b/new name.md'));
  assert.deepEqual(run(g, base.layout).layout.houses['b/new name'], base.layout.houses['b/3']);
});

test('only the changed island is rebuilt; a change in freshness rebuilds none', () => {
  const seen = [];
  const world = createWorld({ onIsland: (i) => seen.push(i.key) });
  const first = run(graph(COUNTS), null, world);
  assert.equal(seen.length, 5);
  seen.length = 0;
  const g = graph(COUNTS);
  g.pages.find((p) => p.id === 'a/3').updated = TODAY;
  const fresh = run(g, first.layout, world);
  assert.deepEqual(seen, []);
  assert.equal(fresh.sea, null);
  assert.equal(fresh.routes, null);
  run(graph({ ...COUNTS, c: 5 }), first.layout, world);
  assert.deepEqual(seen, ['c']);
});

test('broken layout file: sound parts stay, the rest is produced again', () => {
  for (const bad of [null, 'x', [], {}, { v: 2 }, { v: 1, islands: [], houses: 3 }]) assert.deepEqual(run(graph(COUNTS), bad).layout, base.layout);
  const half = JSON.parse(JSON.stringify(base.layout));
  half.islands.b = { x: 'NaN', z: 1 };
  half.islands.c = { x: 1e9, z: 0, reserve: 8, r: 5 };
  half.houses['a/1'] = ['?', 2, 'a'];
  assert.deepEqual(Object.keys(cleanLayout({ v: 1, islands: { q: { x: 0, z: 0, reserve: 8, r: 300 } }, houses: { w: [3, 3, 'q'] } }).houses), []);
  assert.deepEqual(Object.keys(cleanLayout({ v: 1, islands: { q: { x: 0, z: 0, reserve: 8, r: 300 } } }).islands), []);
  assert.deepEqual(Object.keys(cleanLayout(half).islands).sort(), ['a', 'd', 'loose']);
  const r = run(graph(COUNTS), half);
  assertStable({ layout: { islands: { a: base.layout.islands.a }, houses: Object.fromEntries(Object.entries(base.layout.houses).filter(([k]) => k !== 'a/1' && /^(a|d|loose)/.test(k))) } }, r, ['a']);
  assert.equal(Object.keys(r.layout.houses).length, 34);
});

test('dates: invalid, empty and future days are unknown', () => {
  for (const v of ['2026-02-30', '', null, 12, 'yesterday', '2027-01-01', '1700-01-01']) assert.equal(ageOf(v, TODAY), null);
  assert.equal(ageOf('2026-03-10', TODAY), 0);
  assert.equal(ageOf('2026-03-11', TODAY), 0);
  assert.equal(ageOf('2026-02-28T10:00:00', TODAY), 10);
});

test('model: empty and long titles, records, tasks, missing fields', () => {
  const g = graph({ a: 3 }, { tasks: [{ page: 'a/1', due: '2026-03-08' }, { page: 'a/2', due: '2026-02-31' }, { page: 'none', due: null }, null] });
  g.pages[1].title = '  ';
  g.pages[2].title = `<img src=x onerror=alert(1)> ${'long '.repeat(80)}`;
  g.pages.push(page('log/1', undefined, { auto: true, created: '2026-01-02' }), page('log/2', undefined, { auto: true, created: '2026-02-02' }), {}, null);
  g.links.push({ source: 'log/1', target: 'a/0' }, { source: 'a/0', target: 'log/2' }, { source: 'none', target: 'a/0' });
  const m = createModel(g);
  assert.equal(m.notes.length, 3);
  assert.equal(m.noteById.get('a/1').title, 'Untitled note');
  assert.deepEqual(m.noteById.get('a/0').records.map((r) => r.id), ['log/2', 'log/1']);
  assert.deepEqual(m.tasks.map((t) => [t.note.id, t.days]), [['a/1', -2], ['a/2', null]]);
  assert.ok(shorten(m.noteById.get('a/2').title, 40).length <= 41);
  const bare = createModel({ pages: [page('x'), page('y', undefined, { group: 'record' })] });
  assert.deepEqual([bare.topics[0].key, bare.topics[0].label, bare.topics[0].folder], ['loose', 'Loose notes', null]);
  assert.equal(bare.records.length, 0);
  assert.equal(bare.topicField, 'island');
});

test('tasks: several on one note, own titles, shelved ones last and never late', () => {
  const tasks = [
    { page: 'a/0', due: '2026-01-01', shelved: true }, { page: 'a/1', due: '2026-03-12', title: 'Order glass' },
    { page: 'a/1', due: null, title: 'Order glass' }, { page: 'a/1', due: '2026-03-09', title: 'Paint door' },
  ];
  const m = createModel(graph({ a: 2 }, { tasks }));
  assert.deepEqual(m.tasks.map((x) => [x.title, x.late, taskWhen(x)]), [
    ['Paint door', true, 'due yesterday'], ['Order glass', false, 'due in 2 days'],
    ['Order glass', false, 'no due date'], ['a/0', false, 'on the shelf'],
  ]);
  assert.equal(new Set(m.tasks.map((x) => x.key)).size, 4);
  assert.deepEqual(m.tasksOf('a/1').map((x) => x.days), [-1, 2, null]);
  assert.deepEqual(m.tasksOf('none'), []);
});
