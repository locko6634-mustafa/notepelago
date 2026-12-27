// Decides which island every note lives on. A note never changes islands by itself: folder decisions
// and earlier placements are read back from the previous graph and win over anything guessed again.
import { tagsOf } from './markdown.js';

export const LOOSE = 'loose';             // notes that belong nowhere yet
const MIN_VOTES = 2;                      // links needed before a loose note moves to an island
const MIN_SHARE = 0.6;
const MIN_TAGGED = 3;                     // loose notes sharing a tag before the tag becomes an island
const WRAPPER_SHARE = 0.8;                // one folder holding this much of everything is only a wrapper
const MAX_WRAPPERS = 3;
// Folders that sort other folders by kind of work, whatever they hold today.
const SORTING_NAME = /^[\d\s._-]*(projects?|areas?|resources?|archives?|projeler|alanlar|kaynaklar|arşiv)$/iu;
// 2026, 2026-05, 05, "03 March": folders of a journal. "11 Money" is a subject.
const DATED_NAME = /^(?:(?:19|20)\d{2}(?:[\s._-].*)?|\d{1,2}|\d{1,2}[\s._-]+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|oca|şub|nis|haz|tem|ağu|eyl|eki|kas|ara)\p{L}*)$/iu;

export const topicKey = (value) => (typeof value === 'string' ? value.normalize('NFC').trim().replace(/İ/g, 'i').toLowerCase().replace(/\s+/g, '-') : '');
/** A name written in a note's properties: plain text, "[[Boat]]", "[[Projects/Boat|the boat]]", or the first of a list. */
const written = (value) => {
  const text = Array.isArray(value) ? value[0] : value;
  if (typeof text !== 'string') return '';
  const link = /^\[\[([^\]|#]+)[^\]]*\]\]$/.exec(text.trim());
  return link ? nameOf(link[1].trim().replace(/\.md$/i, '')) : text.trim();
};
const trimSlash = (v) => v.replace(/^\/+|\/+$/g, '');
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);

// ---------------------------------------------------------------- folders

function folderTree(paths) {
  const root = { path: '', direct: 0, total: 0, children: new Map() };
  for (const path of paths) {
    let node = root;
    node.total += 1;
    for (const part of path.split('/').slice(0, -1)) {
      if (!node.children.has(part)) node.children.set(part, { path: node.path ? `${node.path}/${part}` : part, direct: 0, total: 0, children: new Map() });
      node = node.children.get(part);
      node.total += 1;
    }
    node.direct += 1;
  }
  return root;
}

/** Does this folder only sort its subfolders, so that they should be the islands? */
function looksLikeContainer(node) {
  const subs = [...node.children.values()];
  if (SORTING_NAME.test(nameOf(node.path))) return true;
  if (subs.length < 2 || node.direct > node.total * 0.25) return false;
  if (subs.filter((s) => DATED_NAME.test(nameOf(s.path))).length > subs.length / 2) return false;      // journal/2026/…
  return (node.total - node.direct) / subs.length >= 2;                                               // people/anna/anna.md
}

/**
 * Folder → island, for folders below the root.
 * @returns {{ folders: Map<string, 'container' | 'island'>, islandOf(path): string | null }}
 */
function readFolders(paths, rules, previous) {
  const kinds = new Map(rules.autoIslands ? previous : []);      // a folder that is away for a while keeps its decision
  const fixed = rules.islandRoots.map(trimSlash).filter(Boolean).sort((a, b) => b.length - a.length);
  if (rules.autoIslands) {
    const visit = (node, depth) => {
      for (const child of node.children.values()) {
        // Everything sits in one folder ("My vault/Notes/…"): look for the islands inside it.
        const wrapper = depth < MAX_WRAPPERS && child.total >= node.total * WRAPPER_SHARE && child.direct * 2 < child.total;
        const kind = previous.get(child.path) ?? ((wrapper && child.children.size > 1) || looksLikeContainer(child) ? 'container' : 'island');
        kinds.set(child.path, kind);
        if (kind !== 'container') continue;
        const deeper = [...child.children.values()].some((sub) => previous.get(sub.path) === 'container');
        if (wrapper || deeper) visit(child, depth + 1);
        else for (const sub of child.children.values()) kinds.set(sub.path, previous.get(sub.path) ?? 'island');
      }
    };
    visit(folderTree(paths), 0);
  }

  return {
    folders: kinds,
    islandOf(path) {
      const parts = path.split('/').slice(0, -1);
      const root = fixed.find((folder) => path.startsWith(`${folder}/`));
      if (root) {
        const depth = root.split('/').length;
        if (parts.length > depth) return parts.slice(0, depth + 1).join('/');
        return rules.autoIslands ? root : null;
      }
      if (!rules.autoIslands || !parts.length) return null;
      let folder = parts[0];
      let i = 1;
      while (kinds.get(folder) === 'container' && i < parts.length) folder += `/${parts[i++]}`;
      return folder;                       // a note directly in a container lives on the container's own island
    },
  };
}

// ---------------------------------------------------------------- names

const SHAPES = { a: 'aáàâãäåā', c: 'cçćč', e: 'eéèêëēę', g: 'gğ', i: 'iıíìîïī', n: 'nñń', o: 'oóòôõöøō', s: 'sşśš', u: 'uúùûüū', y: 'yýÿ', z: 'zžźż' };
const escape = (c) => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

function capital(word, turkish) {
  const first = [...word][0] ?? '';
  return (turkish && first === 'i' ? 'İ' : first.toUpperCase()) + word.slice(first.length);
}

/**
 * Turns a file system name into a readable one. "Wooden boat" stays; "kis-bahcesi" is looked up in the
 * notes to get its spelling back ("Kış Bahçesi"), and otherwise becomes "Kis Bahcesi".
 */
export function islandName(folderName, texts, language = 'en') {
  const clean = folderName.replace(/_/g, ' ').trim();
  if (/\s|\p{Lu}/u.test(clean) || !/^[\x00-\x7f]*$/.test(clean)) return clean;
  const turkish = language === 'tr';
  const words = clean.split('-').filter(Boolean);
  if (!words.length) return clean;
  const shape = (c) => {
    const all = SHAPES[c] ?? c;
    return SHAPES[c] ? `[${all}${all.toUpperCase()}${c === 'i' ? 'İ' : ''}]` : `[${escape(c)}${escape(c.toUpperCase())}]`;
  };
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_/-])${words.map((w) => [...w].map(shape).join('')).join('[ -]')}(?![\\p{L}\\p{N}_/-])`, 'gu');
  const score = new Map();
  for (const text of texts) {
    for (const [found] of text.matchAll(pattern)) {
      if (found === clean && clean.includes('-')) continue;
      const parts = found.split(/[ -]/);
      const joiner = found.includes('-') && parts.length === 2 ? '-' : ' ';
      const written = parts.every((p) => /^\p{Lu}/u.test(p));
      const name = (written ? parts : parts.map((p) => capital(p, turkish))).join(joiner);
      const accents = [...found].filter((c) => c > '\x7f').length;
      score.set(name, (score.get(name) ?? 0) + 12 ** accents);
    }
  }
  const best = [...score].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))[0];
  return best ? best[0] : words.map((w) => capital(w, turkish)).join(' ');
}

// ---------------------------------------------------------------- notes

/**
 * Writes page.topic on every note and returns the islands, largest first.
 * @param {{ page: object, meta: object }[]} notes without records
 * @param {{ source: string, target: string }[]} links
 * @param {{ topics: Map<string, string>, folders: Map<string, string>, named: Set<string>, away: Map<string, [string, string]> }} previous
 *   named: islands without a folder; away: the island a note had before that island or the note went missing
 */
export function assignIslands(notes, links, rules, previous, language) {
  const { folders, islandOf } = readFolders(notes.map((n) => n.page.path), rules, previous.folders);
  const roots = new Set(rules.islandRoots.map(trimSlash));
  const folderIslands = Object.entries(rules.folderIslands).map(([folder, key]) => [`${trimSlash(folder)}/`, key]);

  const topic = new Map();
  const home = new Map();                 // island key → folder on disk
  const named = new Map();                // island key → name written in a note
  // A subfolder of an islandRoots folder is known by its own name, other folders by their path.
  const keyOf = (folder) => {
    const key = topicKey(roots.has(folder.slice(0, Math.max(0, folder.lastIndexOf('/')))) ? nameOf(folder) : folder);
    return key === LOOSE ? `${LOOSE}-` : key;      // a folder called "Loose" is not the island of loose notes
  };
  const folderKey = new Map();
  for (const { page } of notes) {
    const folder = islandOf(page.path);
    if (!folder) continue;
    const key = keyOf(folder);
    folderKey.set(page.id, key);
    if (!home.has(key)) home.set(key, folder);
  }
  const islands = [...home.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  const byLastName = new Map();
  for (const key of islands) byLastName.set(nameOf(key), [...(byLastName.get(nameOf(key)) ?? []), key]);
  const earlier = (id) => [previous.away.get(id)?.[0], previous.topics.get(id)].filter(Boolean);
  const before = new Set([...previous.topics.values(), ...[...previous.away.values()].map(([key]) => key)]);
  const tagIslands = new Set([...before].filter((key) => key.startsWith('#')));
  /** The island a name in a note means. Where the note is now comes first: a new folder with the same name moves nothing. */
  const existing = (value, id) => {
    if (!value) return '';
    const now = earlier(id).find((key) => [key, nameOf(key), key.slice(1)].includes(value) && (home.has(key) || previous.named.has(key)));
    if (now) return now;
    if (home.has(value) || previous.named.has(value)) return value;
    const same = byLastName.get(value) ?? [];
    const known = same.length > 1 ? same.filter((key) => before.has(key)) : same;
    return (known.length === 1 && known[0]) || (tagIslands.has(`#${value}`) ? `#${value}` : '');
  };

  const waiting = [];
  for (const { page, meta } of notes) {
    const { id } = page;
    const own = folderKey.get(id);
    const field = rules.islandFields.find((k) => topicKey(written(meta[k])));
    if (field) {
      const wanted = topicKey(written(meta[field]));
      const key = existing(wanted, id) || wanted;
      topic.set(id, key);
      if (!home.has(key) && key !== LOOSE && !named.has(key)) named.set(key, written(meta[field]));
      continue;
    }
    if (own && roots.size && roots.has(home.get(own).split('/').slice(0, -1).join('/'))) {
      topic.set(id, own);
      continue;
    }
    const mapped = folderIslands.find(([prefix]) => page.path.startsWith(prefix));
    const linked = rules.linkFields.map((k) => existing(topicKey(written(meta[k])), id)).find(Boolean);
    const place = mapped?.[1] || linked || own;
    if (place) topic.set(id, place);
    else waiting.push(page);
  }

  const byFileName = (id) => {
    const stem = topicKey(nameOf(id));
    return islands.find((key) => [key, nameOf(key)].some((k) => stem === k || stem.startsWith(`${k}-`)));
  };
  placeLoose({ byFileName, waiting, notes, links, topic, rules, earlier });

  const texts = notes.map(({ page }) => `${page.title} ${page.excerpt}`);
  const count = new Map();
  for (const { page } of notes) {
    page.topic = topic.get(page.id);
    count.set(page.topic, (count.get(page.topic) ?? 0) + 1);
  }
  const topics = [...count].map(([key, pages]) => {
    const folder = home.get(key) ?? null;
    const label = (Object.hasOwn(rules.labels, key) ? rules.labels[key] : null) ?? (key === LOOSE ? '' : named.get(key) ?? islandName(folder ? nameOf(folder) : key.replace(/^#/, ''), texts, language));
    return { key, label, pages, folder };
  }).sort((a, b) => b.pages - a.pages || (a.key < b.key ? -1 : 1));
  const twice = new Set(topics.map((t) => t.label).filter((label, i, all) => all.indexOf(label) !== i));
  for (const t of topics) {
    const parent = t.folder?.split('/').at(-2);
    if (twice.has(t.label) && parent) t.label = `${t.label} (${parent})`;
  }
  return { topics, folders };
}

/** Notes outside every island: where they were before, else the island their file name starts with, else a shared tag, else where their links point. */
function placeLoose({ byFileName, waiting, notes, links, topic, rules, earlier }) {
  const alive = new Set(topic.values());
  const metaOf = new Map(notes.map((n) => [n.page.id, n.meta]));
  let left = waiting.filter(({ id }) => {
    const key = earlier(id).find((k) => k !== LOOSE && (alive.has(k) || k.startsWith('#')));
    if (!key) return true;
    topic.set(id, key);
    return false;
  }).filter(({ id }) => {
    const key = byFileName(id);
    if (key) topic.set(id, key);
    return !key;
  });

  const tagged = new Map();
  if (rules.tagIslands) {
    for (const { id } of left) for (const tag of new Set(tagsOf(metaOf.get(id)).map(topicKey))) tagged.set(tag, (tagged.get(tag) ?? 0) + 1);
    for (const key of topic.values()) if (key.startsWith('#')) tagged.set(key.slice(1), MIN_TAGGED);      // an existing tag island takes any newcomer
  }
  left = left.filter(({ id }) => {
    const tag = tagsOf(metaOf.get(id)).map(topicKey).find((k) => tagged.get(k) >= MIN_TAGGED);
    if (!tag) return true;
    topic.set(id, `#${tag}`);
    return false;
  });

  const near = new Map(notes.map((n) => [n.page.id, new Set()]));
  for (const { source, target } of links) {
    near.get(source)?.add(target);
    near.get(target)?.add(source);
  }
  const fixedPlaces = new Set(Object.values(rules.folderIslands));      // only its own folder fills such an island
  // A note that has just settled can settle its neighbour; repeating here keeps houses from moving on a later scan.
  for (;;) {
    const settled = new Map();
    for (const { id } of left) {
      const votes = new Map();
      let voters = 0;
      for (const other of [...near.get(id)].sort()) {
        const key = topic.get(other);
        if (!key || key === LOOSE || fixedPlaces.has(key)) continue;
        votes.set(key, (votes.get(key) ?? 0) + (near.get(other).size || 1) ** -0.5);      // a hub says little about its neighbours
        voters += 1;
      }
      if (voters < MIN_VOTES) continue;
      const sum = [...votes.values()].reduce((a, b) => a + b, 0);
      const [key, best] = [...votes].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))[0];
      if (best / sum >= MIN_SHARE) settled.set(id, key);
    }
    if (!settled.size) break;
    for (const [id, key] of settled) topic.set(id, key);
    left = left.filter(({ id }) => !settled.has(id));
  }
  for (const { id } of left) topic.set(id, LOOSE);
}
