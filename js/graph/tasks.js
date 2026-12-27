// Finds open work: notes with a due date, notes in a task folder, and dated checkbox lines.
import { clip, findDay, firstDay, plain, writtenDay } from './markdown.js';

const DONE = new Set(['done', 'completed', 'complete', 'closed', 'cancelled', 'canceled', 'archived', 'tamamlandı', 'tamamlandi', 'bitti', 'iptal']);
/** Put aside on purpose: kept in the list, never late. */
const SHELVED = new Set(['on-hold', 'on hold', 'hold', 'paused', 'waiting', 'someday', 'later', 'shelved', 'deferred', 'backlog',
  'beklemede', 'bekliyor', 'rafta', 'ertelendi']);
const ARCHIVE = /(?:^|\/)[\d\s._-]*(?:archives?|arşiv)\//iu;
const statusOf = (meta) => {
  const value = Array.isArray(meta.status) ? meta.status[0] : meta.status;
  return typeof value === 'string' ? value.replace(/(^|\s)#.*$/, '').trim().replace(/İ/g, 'i').toLowerCase() : '';
};
const isShelved = ({ page, meta }) => SHELVED.has(statusOf(meta)) || ARCHIVE.test(page.path);
const DUE_FIELDS = ['due_at', 'due', 'due_date', 'deadline', 'target_date', 'hedef'];
const DUE_LINE = /\*\*(?:Due|Deadline|Hedef):\*\*([^\n]*)/;
const OPEN_BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.+)$/;
const BOX_DUE = /(?:📅|🗓️?|📆)\s*(\d{4}-\d{2}-\d{2})|[[(]due::\s*(\d{4}-\d{2}-\d{2})\s*[\])]/u;
// Other marks of the Obsidian Tasks format: start, scheduled, created, done, repeat, priority.
const BOX_MARKS = /(?:📅|🗓️?|📆|🛫|⏳|➕|✅|❌)\s*\d{4}-\d{2}-\d{2}|🔁[^📅⏳🛫➕]*|[🔺⏫🔼🔽⏬]\uFE0F?|[[(]\w{1,40}::[^\])]{0,200}[\])]/gu;

function noteTask(note, inTaskFolder) {
  const { page, meta, body } = note;
  if (DONE.has(statusOf(meta))) return null;
  let due = firstDay(meta, DUE_FIELDS);
  const wants = DUE_FIELDS.some((k) => meta[k]);
  if (!inTaskFolder && !wants) return null;
  if (!due && inTaskFolder) {
    const line = DUE_LINE.exec(body)?.[1] ?? '';
    due = findDay(line) ?? writtenDay(line, page.created) ?? writtenDay(page.title, page.created);
  }
  return isShelved(note) ? { page: page.id, due, shelved: true } : { page: page.id, due };
}

function boxTasks(note) {
  const { page, lines, meta } = note;
  const shelved = isShelved(note);
  if (DONE.has(statusOf(meta))) return [];
  const out = [];
  for (const line of lines) {
    const box = OPEN_BOX.exec(line);
    const date = box && BOX_DUE.exec(box[1]);
    const due = date && findDay(date[1] ?? date[2]);
    if (!due) continue;
    const title = clip(plain(box[1].replace(BOX_MARKS, ' ').replace(/(^|\s)#task\b/g, ' ')), 120);
    out.push({ page: page.id, due, ...(title ? { title } : {}), ...(shelved ? { shelved } : {}) });
  }
  return out;
}

export function findTasks(notes, rules) {
  const folders = rules.taskFolders.map((f) => `${f.replace(/\/+$/, '').toLowerCase()}/`);
  const list = [];
  for (const note of notes) {
    if (note.page.auto) continue;
    const path = note.page.path.toLowerCase();
    const task = noteTask(note, folders.some((f) => path.startsWith(f)));
    if (task) list.push(task);
    if (rules.checkboxTasks) list.push(...boxTasks(note));
  }
  const title = new Map(notes.map((n) => [n.page.id, n.page.title]));
  const order = (t) => [t.shelved ? 1 : 0, t.due ?? '9999', (t.title ?? title.get(t.page)).toLowerCase()];
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return list.map((t) => [order(t), t])
    .sort(([a], [b]) => compare(a[0], b[0]) || compare(a[1], b[1]) || compare(a[2], b[2]))
    .map(([, t]) => t);
}
