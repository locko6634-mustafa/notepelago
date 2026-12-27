// Notes folder → graph: links, islands on ordinary folders, custom rules, tasks, dates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph } from './build.js';
import { islandName } from './islands.js';
import { heading, splitFrontmatter, writtenDay } from './markdown.js';
import { parseNote } from '../notes/core/parse.js';
import { extractOutline } from '../notes/editor/text.js';

const NOW = new Date(2026, 5, 15, 12);

function folder(files, options = {}) {
  let previous;
  const build = () => {
    const graph = buildGraph({
      files: Object.entries(files).map(([path, text]) => ({ path, text, modified: '2026-06-01' })),
      vault: 'notes', now: NOW, previous, ...options,
    });
    previous = JSON.parse(JSON.stringify(graph));
    const page = (id) => graph.pages.find((p) => p.id === id);
    return { graph, page, topic: (id) => page(id).topic, islands: Object.fromEntries(graph.topics.map((t) => [t.key, t.pages])) };
  };
  return { files, build };
}
const many = (dir, count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${dir}/note ${i + 1}.md`, `# Note ${i + 1}\n`]));

test('links: alias, heading, embed, unclosed and nested brackets', () => {
  const { graph, page } = folder({
    'a.md': '# A\nsee [[b|note B]] and [[c#Part]] with ![[d]] then [[ never closed\n',
    'b.md': '# B\n[[[c]]] [[]] [[#only a heading]] [[one] bracket]] [[folder/d#x|alias]]\n',
    'c.md': '# C\n[[c]]\n',
    'folder/d.md': '# D\n',
  }).build();
  assert.deepEqual(graph.links.map((l) => [l.source, l.target].sort().join('>')).sort(), ['a>b', 'a>c', 'a>folder/d', 'b>folder/d']);
  assert.equal(page('a').excerpt, 'see note B and c with !d then [[ never closed');
});

test('links: Markdown links to local notes count, web addresses do not; case does not matter', () => {
  const { graph } = folder({
    'a.md': '[one](sub/My%20note.md) [web](https://example.com/b.md) [[SUB/other]]', 'b.md': '', 'sub/My note.md': '', 'sub/Other.md': '',
  }).build();
  assert.deepEqual(graph.links.map((l) => l.target).sort(), ['sub/My note', 'sub/Other']);
});

test('ordinary folders: every top folder is an island, deeper folders stay on it', () => {
  const { islands, graph } = folder({
    ...many('Recipes', 6), ...many('Recipes/Soups', 2), ...many('Books', 3), ...many('Work', 2), 'Ideas.md': '# Ideas\n',
  }).build();
  assert.deepEqual(islands, { recipes: 8, books: 3, work: 2, loose: 1 });
  assert.deepEqual(graph.topics.map((t) => [t.label, t.folder]), [['Recipes', 'Recipes'], ['Books', 'Books'], ['Work', 'Work'], ['', null]]);
});

test('a folder that only sorts other folders gives an island to each of them', () => {
  const { islands, graph } = folder({
    ...many('Projects/Boat', 3), ...many('Projects/Garden', 2), 'Projects/overview.md': '# Overview\n',
    ...many('Clients/North', 3), ...many('Clients/South', 4), ...many('Books', 2),
  }).build();
  assert.deepEqual(islands, { 'projects/boat': 3, 'projects/garden': 2, projects: 1, 'clients/north': 3, 'clients/south': 4, books: 2 });
  assert.equal(graph.topics.find((t) => t.key === 'projects/boat').label, 'Boat');
});

test('journals split by year, and folders with one note each, stay one island', () => {
  const { islands } = folder({
    ...many('Journal/2025', 5), ...many('Journal/2026', 5),
    'People/Ada/Ada.md': '', 'People/Bo/Bo.md': '', 'People/Cy/Cy.md': '', 'Books/x.md': '',
  }).build();
  assert.deepEqual(islands, { journal: 10, people: 3, books: 1 });
});

test('one folder around everything is only a wrapper', () => {
  const { islands } = folder({ ...many('My notes/Recipes', 4), ...many('My notes/Books', 3), 'My notes/readme.md': '' }).build();
  assert.deepEqual(islands, { 'my-notes/recipes': 4, 'my-notes/books': 3, 'my-notes': 1 });
});

test('folder decisions are permanent: adding or removing notes never regroups an island', () => {
  const f = folder({ ...many('Garden', 2), ...many('Books', 2) });
  f.build();
  Object.assign(f.files, many('Garden/Beds', 9), many('Garden/Trees', 9));
  assert.deepEqual(f.build().islands, { garden: 20, books: 2 });

  const g = folder({ ...many('Studio/Clay', 3), ...many('Studio/Glaze', 3), ...many('Books', 2) });
  assert.equal(g.build().topic('Studio/Clay/note 1'), 'studio/clay');
  Object.assign(g.files, many('Studio', 20));
  const after = g.build();
  assert.equal(after.topic('Studio/Clay/note 1'), 'studio/clay');
  assert.equal(after.topic('Studio/note 1'), 'studio');
});

test('the island field wins, joins an existing island by name and can open a new one', () => {
  const { topic, graph } = folder({
    ...many('Projects/Boat', 2), ...many('Projects/Garden', 2),
    'Projects/Garden/anchor.md': '---\nisland: Boat\n---\n', 'tea.md': '---\nisland: Tea Notes\n---\n', 'sail.md': '---\nproject: boat\n---\n', 'none.md': '---\nproject: missing\n---\n',
  }).build();
  assert.equal(topic('Projects/Garden/anchor'), 'projects/boat');
  assert.equal(topic('sail'), 'projects/boat');
  assert.equal(topic('tea'), 'tea-notes');
  assert.equal(topic('none'), 'loose');
  assert.equal(graph.topics.find((t) => t.key === 'tea-notes').label, 'Tea Notes');
});

test('loose notes: file name, shared tag, then link votes; each stays where it settled', () => {
  const f = folder({
    ...many('Boat', 3),
    'boat-varnish.md': '# Varnish\n',
    'one vote.md': '[[Boat/note 1]]', 'two votes.md': '[[Boat/note 1]] [[Boat/note 2]]',
    'a.md': '---\ntags: [tea, x]\n---\n', 'b.md': '---\ntags:\n  - tea\n---\n', 'c.md': '---\ntags: "#tea"\n---\n',
  });
  const { topic, graph } = f.build();
  assert.deepEqual(['boat-varnish', 'one vote', 'two votes', 'a', 'b', 'c'].map(topic), ['boat', 'loose', 'boat', '#tea', '#tea', '#tea']);
  assert.equal(graph.topics.find((t) => t.key === '#tea').label, 'Tea');

  f.files['two votes.md'] = 'no links left';
  delete f.files['c.md'];
  f.files['new.md'] = '---\nisland: Tea\n---\n';
  const later = f.build();
  assert.deepEqual(['two votes', 'a', 'new'].map(later.topic), ['boat', '#tea', '#tea']);
});

test('a chain of votes settles in the first scan', () => {
  const f = folder({ ...many('Boat', 2), 'a.md': '[[b]] [[Boat/note 1]]', 'b.md': '[[Boat/note 1]] [[Boat/note 2]]' });
  const first = f.build();
  assert.deepEqual([first.topic('a'), first.topic('b')], ['boat', 'boat']);
  assert.deepEqual(f.build().graph.pages.map((p) => p.topic), first.graph.pages.map((p) => p.topic));
});

test('custom rules: fixed roots, named folders, own fields, records', () => {
  const rules = {
    autoIslands: false, tagIslands: false, islandRoots: ['projects'], islandFields: ['topic'], folderIslands: { 'desk/': 'desk' },
    labels: { desk: 'My desk' }, records: ['log/'], nonsense: 1, skipFolders: 'wrong type',
  };
  const { topic, page, graph } = folder({
    'projects/sea-light/plan.md': '# Sea Light plan\n', 'projects/sea-light/more.md': '', 'projects/x.md': '', 'desk/now.md': '',
    'tasks/sea-light-lamp.md': '', 'ideas/two.md': '[[projects/sea-light/plan]] [[projects/sea-light/more]]', 'ideas/one.md': '',
    'log/1.md': '# Entry\n[[projects/sea-light/plan]]', 'CLAUDE.md': '', 'Templates/t.md': '',
  }, { rules }).build();
  assert.deepEqual(['projects/sea-light/plan', 'projects/x', 'desk/now', 'tasks/sea-light-lamp', 'ideas/two', 'ideas/one'].map(topic),
    ['sea-light', 'loose', 'desk', 'sea-light', 'sea-light', 'loose']);
  assert.equal(page('log/1').auto, true);
  assert.equal(page('CLAUDE').auto, true);
  assert.equal(topic('log/1'), undefined);
  assert.equal(page('Templates/t'), undefined);
  assert.equal(graph.topicField, 'topic');
  assert.deepEqual(graph.topics.map((t) => t.label).sort(), ['', 'My desk', 'Sea Light']);
});

test('a damaged previous graph is ignored', () => {
  for (const previous of [null, [], { pages: 5 }, { pages: [1, { id: 'x', topic: 5 }], folders: { Books: 'odd' } }]) {
    assert.equal(folder(many('Books', 3), { previous }).build().islands.books, 3);
  }
});

test('a folder that is away for a while keeps its decision', () => {
  const garden = { ...many('Garden', 3), ...many('Garden/Beds', 1), ...many('Garden/Trees', 1) };
  const first = folder({ ...garden, ...many('Books', 3) }).build();
  assert.equal(first.islands.garden, 5);
  const away = folder(many('Books', 3), { previous: first.graph }).build();
  const back = folder({ ...garden, ...many('Garden/Beds', 9), ...many('Garden/Trees', 9), ...many('Books', 3) }, { previous: away.graph }).build();
  assert.deepEqual(Object.keys(back.islands).sort(), ['books', 'garden']);
});

test('nested sorting folders stay open when something new lands beside them', () => {
  const inner = { ...many('Docs/Plans', 2), ...many('Docs/Notes/Home', 2), ...many('Docs/Notes/Projects/Boat', 9), ...many('Docs/Notes/Projects/Tea', 9) };
  const first = folder(inner).build();
  const next = folder({ ...inner, ...many('Other', 12) }, { previous: first.graph }).build();
  for (const p of first.graph.pages) assert.equal(next.graph.pages.find((q) => q.id === p.id).topic, p.topic);
  assert.equal(first.islands['docs/notes/projects/boat'], 9);
});

test('a new folder does not take notes from another island', () => {
  const topicOf = (graph, id) => graph.pages.find((p) => p.id === id).topic;
  const boat = { ...many('Boat', 4), 'tea-log.md': '[[Boat/note 1]] [[Boat/note 2]] [[Boat/note 3]]' };
  const first = folder(boat).build().graph;
  assert.equal(topicOf(first, 'tea-log'), 'boat');
  assert.equal(topicOf(folder({ ...boat, ...many('Tea', 1) }, { previous: first }).build().graph, 'tea-log'), 'boat');

  const project = { ...many('Projects/Boat', 3), 'sail.md': '---\nisland: Boat\n---\n' };
  const one = folder(project).build().graph;
  assert.equal(topicOf(one, 'sail'), 'projects/boat');
  assert.equal(topicOf(folder({ ...project, ...many('Archive/Boat', 1) }, { previous: one }).build().graph, 'sail'), 'projects/boat');

  const named = { 'a.md': '---\nisland: Garden\n---\n', 'b.md': '---\nisland: "[[Garden]]"\n---\n' };
  const two = folder(named).build().graph;
  assert.deepEqual([topicOf(two, 'a'), topicOf(two, 'b')], ['garden', 'garden']);
  const later = folder({ ...named, 'c.md': '---\nisland: Garden\n---\n', ...many('Projects/Garden', 3) }, { previous: two }).build().graph;
  assert.deepEqual(['a', 'b', 'c'].map((id) => topicOf(later, id)), ['garden', 'garden', 'garden']);
});

test('folders: Projects starts open, numbered subjects are not a journal, odd names are safe', () => {
  const start = folder(many('Projects', 3)).build().graph;
  const grown = folder({ ...many('Projects', 3), ...many('Projects/Boat', 4), ...many('Projects/Tea', 4) }, { previous: start }).build().islands;
  assert.deepEqual(grown, { projects: 3, 'projects/boat': 4, 'projects/tea': 4 });
  const decimal = folder({ ...many('10-19 Life/11 Money', 3), ...many('10-19 Life/12 Health', 3), ...many('20-29 Work/21 Clients', 3) }).build().islands;
  assert.equal(decimal['10-19-life/11-money'], 3);
  const odd = folder({ ...many('constructor', 2), ...many('Loose', 2), 'x.md': '' }).build();
  assert.equal(odd.graph.topics.find((t) => t.key === 'constructor').label, 'Constructor');
  assert.equal(odd.islands.loose, 1);
});

test('tasks: work that is put aside or archived is never late', () => {
  const { graph } = folder({
    'Work/a.md': '---\nstatus: on-hold\ndue: 2026-01-01\n---\n- [ ] Call 📅 2026-02-01\n',
    'Archive/b.md': '- [ ] Old 📅 2023-01-01\n',
    'Work/c.md': '---\nstatus: BİTTİ\ndue: 2026-01-01\n---\n',
    'Work/d.md': '---\nstatus:\n  - done\ndue: 2026-01-01\n---\n',
    'Work/e.md': '---\nstatus: done # finally\ndue: 2026-01-01\n---\n',
    'Work/f.md': '````\n```\n- [ ] code 📅 2026-06-01\n```\n````\n',
  }).build();
  assert.deepEqual(graph.tasks.map((t) => [t.page, t.shelved]), [['Archive/b', true], ['Work/a', true], ['Work/a', true]]);
});

test('island names: file system names become readable, spelling comes back from the notes', () => {
  assert.equal(islandName('Wooden boat', []), 'Wooden boat');
  assert.equal(islandName('kitchen-ideas', []), 'Kitchen Ideas');
  assert.equal(islandName('kitchen_ideas', []), 'kitchen ideas');
  assert.equal(islandName('kis-bahcesi', ['the Kış Bahçesi plan'], 'tr'), 'Kış Bahçesi');
  assert.equal(islandName('ispanyolca', [], 'tr'), 'İspanyolca');
  assert.equal(islandName('cafe-list', ['our café list']), 'Café List');
});

test('islands with the same name show their parent folder', () => {
  const { graph } = folder({ ...many('Projects/Notes', 2), ...many('Projects/Boat', 2), ...many('Notes', 3) }).build();
  assert.deepEqual(graph.topics.filter((t) => t.label.startsWith('Notes')).map((t) => t.label), ['Notes', 'Notes (Projects)']);
});

test('tasks: dated notes, task folder, checkbox lines, done and shelved work', () => {
  const { graph } = folder({
    'Work/report.md': '---\ndue: 2026-06-20\n---\n# Report\n',
    'Work/old.md': '---\ndue: 2026-01-01\nstatus: done\n---\n',
    'Work/wait.md': '---\ndue: 2026-01-01\nstatus: On-Hold\n---\n# Wait\n',
    'Work/bad date.md': '---\ndue: 2026-02-30\n---\n',
    'Tasks/call.md': '# Call the mason 19 June\n',
    'Tasks/undated.md': '# Someday maybe\n',
    'Books/list.md': '- [ ] Return the atlas 📅 2026-06-14 🔁 every month\n- [x] Paid 📅 2026-06-01\n- [ ] no date\n```\n- [ ] code 📅 2026-06-01\n```\n- [ ] Renew [due:: 2026-07-01] #task\n',
  }).build();
  assert.deepEqual(graph.tasks, [
    { page: 'Books/list', due: '2026-06-14', title: 'Return the atlas' },
    { page: 'Tasks/call', due: '2026-06-19' },
    { page: 'Work/report', due: '2026-06-20' },
    { page: 'Books/list', due: '2026-07-01', title: 'Renew' },
    { page: 'Work/bad date', due: null },
    { page: 'Tasks/undated', due: null },
    { page: 'Work/wait', due: '2026-01-01', shelved: true },
  ]);
});

test('written dates: English and Turkish, ranges, next year', () => {
  assert.equal(writtenDay('due 19 December', '2026-06-01'), '2026-12-19');
  assert.equal(writtenDay('Dec 19, 2027', '2026-06-01'), '2027-12-19');
  assert.equal(writtenDay('16-20 Kasım', '2026-06-01'), '2026-11-20');
  assert.equal(writtenDay('5 Ocak', '2026-12-01'), '2027-01-05');
  assert.equal(writtenDay('5 marbles', '2026-12-01'), null);
  assert.equal(writtenDay('31 February', '2026-01-01'), null);
});

test('frontmatter: lists, quotes, JSON, missing end', () => {
  assert.deepEqual({ ...splitFrontmatter('---\ntitle: "A: b"\ntags: [x, "y"]\nrefs:\n  - one\n  - two\n---\nbody').meta }, { title: 'A: b', tags: ['x', 'y'], refs: ['one', 'two'] });
  assert.equal(splitFrontmatter('---\n{"title": "J"}\n---\nbody').meta.title, 'J');
  assert.equal(splitFrontmatter('---\nno end').body, '---\nno end');
});

test('dates: frontmatter, file name, git, then the file itself', () => {
  const read = (path, text, git) => buildGraph({ files: [{ path, text, modified: '2026-06-01', git }], vault: 'v', now: NOW }).pages[0];
  assert.deepEqual([read('a.md', '---\ncreated: 2026-01-02\n---\n').created, read('a.md', '').updated], ['2026-01-02', '2026-06-01']);
  assert.equal(read('2026-03-04.md', '').updated, '2026-03-04');
  assert.deepEqual([read('a.md', '', { first: '2025-01-01', last: '2025-02-01' })].map((p) => [p.created, p.updated]), [['2025-01-01', '2025-02-01']]);
});

test('headings: closing marks need a space before them', () => {
  assert.deepEqual(['# A', '## B ##', '# C#', '### D  ', '#no', '# #'].map((l) => heading(l)?.text), ['A', 'B', 'C#', 'D', undefined, '']);
});

test('one hostile line cannot stall the app', () => {
  const size = 20000;
  const lines = [`# a${' '.repeat(size)}b`, `# ${'#'.repeat(size)}x`, '*a '.repeat(size), '[x]('.repeat(size), '[['.repeat(size), '[[a|'.repeat(size),
    '<'.repeat(size), '`'.repeat(size), '](a'.repeat(size), `- [ ] ${'[a::'.repeat(size)} 📅 2026-01-01`, '\n'.repeat(size), `**${'a'.repeat(size)}`];
  for (const line of lines) {
    const start = performance.now();
    folder({ 'x.md': `${line}\n` }).build();
    parseNote('x.md', line);
    extractOutline(line);
    const ms = performance.now() - start;
    assert.ok(ms < 3000, `${Math.round(ms)} ms for ${JSON.stringify(line.slice(0, 12))}`);
  }
});

test('islands and notes that are missing for one scan come back to where they were', () => {
  const f = folder({ ...many('Projects/Boat', 3), ...many('Projects/Garden', 3), ...many('Archive/Boat', 3), ...many('Archive/Old', 3), ...many('Garden', 3),
    'one.md': '---\nisland: Boat\n---\n', 'two.md': '---\nproject: Boat\n---\n', 'three.md': '---\nisland: Garden\n---\n' });
  // the notes were placed while only one island had each name
  const all = { ...f.files };
  const hide = (test) => { for (const path of Object.keys(all)) if (test(path)) delete f.files[path]; };
  hide((path) => path.startsWith('Archive/') || path.startsWith('Projects/Garden'));
  const at = () => { const g = f.build(); return ['one', 'two', 'three'].map((id) => g.page(id)?.topic); };
  const first = at();
  assert.deepEqual(first, ['projects/boat', 'projects/boat', 'garden']);
  Object.assign(f.files, all);
  assert.deepEqual(at(), first);
  hide((path) => path.startsWith('Projects/'));
  at();
  Object.assign(f.files, all);
  assert.deepEqual(at(), first);
  hide(() => true);
  at();
  Object.assign(f.files, all);
  assert.deepEqual(at(), first);
  assert.deepEqual(f.build().graph.away, {});
});

test('an island named only in a note survives a scan without any notes', () => {
  const f = folder({ 'g.md': '---\nisland: Garden\n---\n', ...many('Boat', 3) });
  assert.equal(f.build().topic('g'), 'garden');
  Object.assign(f.files, many('Projects/Garden', 3));
  assert.equal(f.build().topic('g'), 'garden');
  const all = { ...f.files };
  for (const path of Object.keys(all)) delete f.files[path];
  f.build();
  Object.assign(f.files, all);
  assert.equal(f.build().topic('g'), 'garden');
});

test('a note placed by its file name goes back when its folder does, but not after 90 days', () => {
  for (const [day, expected] of [['2026-07-10', 'boat'], ['2026-12-10', 'tea']]) {
    const boat = many('Boat', 3);
    const f = { ...boat, 'boat-tea.md': 'x' };
    let previous;
    const scan = (now) => {
      previous = JSON.parse(JSON.stringify(buildGraph({ vault: 'n', previous, now: new Date(`${now}T12:00`), files: Object.entries(f).map(([path, text]) => ({ path, text, modified: '2026-06-01' })) })));
      return previous.pages.find((p) => p.id === 'boat-tea').topic;
    };
    assert.equal(scan('2026-07-01'), 'boat');
    for (const path of Object.keys(boat)) delete f[path];
    f['boat-tea.md'] = '---\ntags: [tea]\n---\n';
    for (const i of [1, 2]) f[`t${i}.md`] = '---\ntags: [tea]\n---\n';
    assert.equal(scan('2026-07-02'), '#tea');
    if (expected === 'tea') scan('2026-12-09');
    Object.assign(f, boat);
    assert.equal(scan(day), expected === 'tea' ? '#tea' : 'boat');
  }
});
