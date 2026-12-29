// graph.json → map model. Pure computation: no DOM, no three.js.
//   topic = island, note = house, record = a page written by a machine (no house; listed in the note's history).
import { locale, n as plural, t } from '../i18n/index.js';
import { LOOSE } from './layout.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' ? v : '');
const DAY = 86400000;

/** "YYYY-MM-DD…" → start of that day in UTC (ms), or null; null for days that do not exist. */
export function dayMs(value) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(text(value));
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return new Date(ms).toISOString().slice(0, 10) === m[0] ? ms : null;
}

/** Days ago; null ("date unknown") when the date is missing, broken or in the future. */
export function ageOf(value, today) {
  const a = dayMs(value);
  const b = dayMs(today);
  if (a === null || b === null) return null;
  const days = Math.round((b - a) / DAY);
  return days < -1 || days > 36500 ? null : Math.max(0, days);
}

export function agoText(age) {
  if (age === null) return t('date unknown');
  if (age === 0) return t('today');
  if (age === 1) return t('yesterday');
  if (age < 30) return plural(age, '{n} day ago', '{n} days ago');
  if (age < 365) return plural(Math.round(age / 30), '{n} month ago', '{n} months ago');
  return t('over a year ago');
}

/** Days left → text. */
export function dueText(days) {
  if (days === null) return t('no due date');
  if (days < -1) return plural(-days, '{n} day late', '{n} days late');
  if (days === -1) return t('due yesterday');
  if (days === 0) return t('due today');
  if (days === 1) return t('due tomorrow');
  return plural(days, 'due in {n} day', 'due in {n} days');
}

/** When a task is due; shelved tasks have no urgency. */
export const taskWhen = (task) => (task.shelved ? t('on the shelf') : dueText(task.days));

export function shorten(value, max) {
  const full = text(value);
  if (full.length <= max) return full;
  const cut = full.lastIndexOf(' ', max);
  return `${full.slice(0, cut > max * 0.6 ? cut : max).replace(/[\s,:;(–—-]+$/, '')}…`;
}

export function createModel(graph) {
  const now = new Date();
  const local = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const today = dayMs(graph.today) === null ? local : graph.today;

  const notes = [];
  const records = [];
  const noteById = new Map();
  const recordById = new Map();
  for (const p of arr(graph.pages)) {
    if (!p || typeof p.id !== 'string') continue;
    const base = { id: p.id, path: text(p.path) || `${p.id}.md`, title: text(p.title).trim() || t('Untitled note'), excerpt: text(p.excerpt) };
    if (p.auto === true) {
      const r = { ...base, date: text(p.created) };
      records.push(r);
      recordById.set(r.id, r);
    } else {
      const n = {
        ...base,
        topic: text(p.topic) || LOOSE,
        age: ageOf(p.updated, today),
        created: text(p.created),
        ideas: arr(p.ideas).filter((i) => i && i.title).map((i) => ({ title: text(i.title), excerpt: text(i.excerpt) })),
        tags: arr(p.tags).filter((v) => typeof v === 'string'),
        aliases: arr(p.aliases).filter((v) => typeof v === 'string'),
        links: 0,
        records: [],
        tier: 0,
      };
      notes.push(n);
      noteById.set(n.id, n);
    }
  }
  records.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const near = new Map(notes.map((n) => [n.id, new Set()]));
  const history = new Map();
  for (const l of arr(graph.links)) {
    if (!l) continue;
    if (near.has(l.source) && near.has(l.target) && l.source !== l.target) {
      near.get(l.source).add(l.target);
      near.get(l.target).add(l.source);
    }
    for (const [note, rec] of [[l.source, l.target], [l.target, l.source]]) {
      if (near.has(note) && recordById.has(rec)) {
        if (!history.has(note)) history.set(note, new Set());
        history.get(note).add(rec);
      }
    }
  }
  const order = new Map(records.map((r, i) => [r.id, i]));
  for (const n of notes) {
    n.links = near.get(n.id).size;
    n.records = [...(history.get(n.id) || [])].sort((a, b) => order.get(a) - order.get(b)).map((id) => recordById.get(id));
  }

  // house size: rank by number of links (cottage, courtyard house, mansion, domed house)
  const degrees = notes.map((n) => n.links).sort((a, b) => a - b);
  const step = [0.45, 0.8, 0.965].map((q) => Math.max(1, degrees[Math.floor(degrees.length * q)] ?? 1));
  for (const n of notes) n.tier = step.filter((s) => n.links > s).length;

  const byTopic = new Map();
  for (const n of notes) {
    if (!byTopic.has(n.topic)) byTopic.set(n.topic, []);
    byTopic.get(n.topic).push(n);
  }
  const known = new Map(arr(graph.topics).filter(Boolean).map((x) => [x.key, x]));
  const labelOf = (key) => text(known.get(key)?.label) || (key === LOOSE ? t('Loose notes') : key);
  const topics = [...byTopic].map(([key, list]) => {
    const ages = list.map((n) => n.age).filter((a) => a !== null).sort((a, b) => a - b);
    return {
      key, label: labelOf(key), folder: text(known.get(key)?.folder) || null, notes: list, count: list.length, age: ages[0] ?? null, middle: ages[ages.length >> 1] ?? 0,
    };
  }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, locale()));
  const topicByKey = new Map(topics.map((x) => [x.key, x]));

  // a note can hold several tasks: `key` tells them apart, `title` is the line of the task or the title of the note
  const tasksByNote = new Map();
  const tasks = arr(graph.tasks).filter((x) => x && noteById.has(x.page)).map((x) => {
    const note = noteById.get(x.page);
    const due = dayMs(x.due);
    const days = due === null ? null : Math.round((due - dayMs(today)) / DAY);
    const shelved = x.shelved === true;
    return { note, title: text(x.title).trim() || note.title, days, shelved, late: !shelved && days !== null && days < 0 };
  }).sort((a, b) => a.shelved - b.shelved || (a.days === null) - (b.days === null) || a.days - b.days
    || a.title.localeCompare(b.title, locale()));
  const used = new Map();
  for (const task of tasks) {
    const name = `${task.note.id}\n${task.title}`;
    const nth = used.get(name) ?? 0;
    used.set(name, nth + 1);
    task.key = nth ? `${name}\n${nth}` : name;
    if (!tasksByNote.has(task.note.id)) tasksByNote.set(task.note.id, []);
    tasksByNote.get(task.note.id).push(task);
  }

  return {
    today,
    topicField: text(graph.topicField) || 'island',
    notes,
    noteById,
    topics,
    topicByKey,
    records,
    tasks,
    /** Tasks of one note, most urgent first. */
    tasksOf: (id) => tasksByNote.get(id) ?? [],
    /** Linked notes, best connected first. */
    neighbors: (id) => [...(near.get(id) || [])].map((i) => noteById.get(i)).sort((a, b) => b.links - a.links || (a.id < b.id ? -1 : 1)),
    /** Every link once: [id, id] */
    links: notes.flatMap((n) => [...near.get(n.id)].filter((i) => n.id < i).map((i) => [n.id, i])),
  };
}
