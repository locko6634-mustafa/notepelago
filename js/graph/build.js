// Notes folder → graph.json (v3): what the map, the topic list and the search are drawn from.
// Runs in the desktop app's worker thread and in the browser demo; the caller reads the files.
import { linkTargets, localDay, readNote } from './markdown.js';
import { LOOSE, assignIslands } from './islands.js';
import { normalizeRules } from './rules.js';
import { findTasks } from './tasks.js';

export const GRAPH_VERSION = 3;
const KEEP_DAYS = 90;      // as long as the map keeps the spot of a missing note

/** Is this path left out of the map altogether? Hidden names and skipped folders. */
export function isSkipped(path, rules) {
  const skip = new Set(rules.skipFolders.map((f) => f.toLowerCase()));
  return path.split('/').some((part, i, all) => part.startsWith('.') || (i < all.length - 1 && skip.has(part.toLowerCase())));
}

function readPrevious(graph) {
  const topics = new Map();
  const folders = new Map();
  const named = new Set();
  const away = new Map();
  if (graph && Array.isArray(graph.pages)) {
    for (const p of graph.pages) if (typeof p?.id === 'string' && typeof p.topic === 'string') topics.set(p.id, p.topic);
    for (const [id, [key, since, noFolder]] of Object.entries(graph.away ?? {})) {
      if (typeof key !== 'string' || typeof since !== 'string') continue;
      away.set(id, [key, since]);
      if (noFolder) named.add(key);
    }
    for (const [path, kind] of Object.entries(graph.folders ?? {})) if (kind === 'container' || kind === 'island') folders.set(path, kind);
    for (const t of graph.topics ?? []) if (t.folder === null) named.add(t.key);
  }
  return { topics, folders, named, away };
}

/** Notes whose island (or which themselves) are missing in this scan: they go back when it returns. */
function stillAway(before, pages, topics, today) {
  const now = new Map(pages.map((p) => [p.id, p.topic]));
  const islands = new Set(topics.map((t) => t.key));
  const oldest = localDay(new Date(new Date(`${today}T12:00`).getTime() - KEEP_DAYS * 86400000));
  const away = {};
  for (const id of new Set([...before.away.keys(), ...before.topics.keys()])) {
    const [key, since] = before.away.get(id) ?? [before.topics.get(id), today];
    if (key === LOOSE || since < oldest || (now.has(id) && (now.get(id) === key || islands.has(key)))) continue;
    away[id] = before.named.has(key) ? [key, since, true] : [key, since];
  }
  return away;
}

/** Link target → page id: the exact path first, then the file name; the shallowest path wins a tie. */
function createResolver(pages) {
  const exact = new Map(pages.map((p) => [p.id.toLowerCase(), p.id]));
  const byName = new Map();
  for (const { id } of pages) {
    const name = id.slice(id.lastIndexOf('/') + 1).toLowerCase();
    const have = byName.get(name);
    if (!have || id.split('/').length < have.split('/').length) byName.set(name, id);
  }
  return (target) => {
    const key = target.trim().replace(/\.md$/i, '').replace(/^\/+|\/+$/g, '').toLowerCase();
    return exact.get(key) ?? byName.get(key.slice(key.lastIndexOf('/') + 1)) ?? null;
  };
}

/**
 * @param {object} input
 * @param {{ path: string, text: string, modified: string, git?: { first: string, last: string } }[]} input.files .md files, POSIX paths
 * @param {string} input.vault folder name
 * @param {object} [input.rules] overrides of DEFAULT_RULES
 * @param {object} [input.previous] the last graph of the same folder
 */
export function buildGraph({ files, vault, rules: rawRules, previous, language = 'en', now = new Date() }) {
  const rules = normalizeRules(rawRules);
  const notes = files.filter((f) => !isSkipped(f.path, rules))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => readNote(f, rules));
  for (const { page } of notes) {
    if (rules.recordNotes.includes(page.path) || rules.records.some((prefix) => page.path.startsWith(prefix))) page.auto = true;
  }

  const resolve = createResolver(notes.map((n) => n.page));
  const seen = new Set();
  const links = [];
  for (const { page, body, meta } of notes) {
    const refs = Array.isArray(meta.refs) ? meta.refs.filter((r) => typeof r === 'string') : [];
    for (const target of [...linkTargets(body), ...refs]) {
      const to = resolve(target);
      const key = to && [page.id, to].sort().join('\n');
      if (!to || to === page.id || seen.has(key)) continue;
      seen.add(key);
      links.push({ source: page.id, target: to });
    }
  }

  const before = readPrevious(previous);
  const { topics, folders } = assignIslands(notes.filter((n) => !n.page.auto), links, rules, before, language);
  const pages = notes.map((n) => n.page);
  return {
    version: GRAPH_VERSION,
    generated: now.toISOString(),
    today: localDay(now),
    vault,
    topicField: rules.islandFields[0] ?? 'island',
    folders: Object.fromEntries(folders),
    topics,
    tasks: findTasks(notes, rules),
    pages,
    away: stillAway(before, pages, topics, localDay(now)),
    links,
  };
}

export { LOOSE };
