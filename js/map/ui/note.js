// Reading panel: the whole note, its tasks, linked notes and history. The text is read from disk; only a task box
// that is ticked here is written back.
import { n, t } from '../../i18n/index.js';
import { fold } from '../../ui/format.js';
import { setTaskAtLine } from '../../notes/editor/text.js';
import { errorText, unwrap } from '../../notes/core/util.js';
import { agoText, taskWhen } from '../model.js';
import { createResolver } from './links.js';
import { recordRow } from './log.js';
import { createPagedList, h, rowButton, wirePreview } from './parts.js';

const READING_URL = '../../notes/reading/index.js';
const LONG_TITLE = 70;
const MAX_TASKS = 4;

/**
 * actions: readFile(path), changeFile(path, change, expected), fileUrl(path), openNote(id), openIsland(key), openPath(path),
 *          openMissing(target, from), addTask(note), searchFor(text), close(), preview(id|null)
 */
export function createNotePanel(root, model, actions) {
  let note = null;
  let shown = null;          // file text on screen
  let handle = null;
  let run = 0;               // a late read must not overwrite a newer note
  let resolve = createResolver(model);

  const topic = h('button', { class: 'link', attrs: { type: 'button' }, on: { click: () => actions.openIsland(note.topic) } });
  const edit = h('button', { class: 'btn', text: t('Edit'), attrs: { type: 'button' }, on: { click: () => actions.openPath(note.path) } });
  const addTask = h('button', { class: 'link', text: t('Add task'), attrs: { type: 'button' }, on: { click: () => actions.addTask(note) } });
  const close = h('button', { class: 'link', text: t('Close'), attrs: { type: 'button' }, on: { click: () => actions.close() } });
  const title = h('h1', { class: 'note__title', attrs: { id: 'note-title', tabindex: '-1' } });
  const written = h('p', { class: 'note__meta' });
  const tasks = h('div', { class: 'note__tasks' });
  const problem = h('p', { class: 'note__problem', attrs: { role: 'status', hidden: true } });
  const text = h('div', { class: 'note__text', attrs: { 'data-wait': t('Reading the note') } });
  const linkedList = createPagedList({
    size: 24,
    more: (count) => n(count, 'Show {n} more note', 'Show {n} more notes'),
    className: 'rows rows--pair',
    row: (other) => rowButton({
      title: other.title,
      detail: t('{topic}, {ago}', { topic: model.topicByKey.get(other.topic)?.label ?? '', ago: agoText(other.age) }),
      key: other.id,
      note: other.id,
      onClick: () => actions.openNote(other.id),
    }),
  });
  const linked = h('section', { class: 'note__part', attrs: { 'aria-labelledby': 'note-linked' } }, [
    h('h2', { text: t('Linked notes'), attrs: { id: 'note-linked' } }), linkedList.el,
  ]);
  const pastTitle = h('summary');
  const pastList = createPagedList({ size: 30, more: (count) => n(count, 'Show {n} more record', 'Show {n} more records'), row: (r) => recordRow(r, () => actions.openPath(r.path)) });
  const past = h('details', { class: 'note__part note__past' }, [pastTitle, pastList.el]);
  const scroller = h('div', { class: 'note__scroll' }, [title, written, tasks, problem, text, linked, past]);
  const el = h('article', { class: 'note', attrs: { 'aria-labelledby': 'note-title', hidden: true } }, [
    h('div', { class: 'note__in' }, [
      h('div', { class: 'note__top' }, [topic, h('div', { class: 'note__acts' }, [edit, addTask, close])]),
      scroller,
    ]),
  ]);
  root.append(el);
  wirePreview(linked, actions.preview);

  const ctx = {
    vault: { read: (path) => actions.readFile(path), fileUrl: (path) => actions.fileUrl(path) },
    resolveLink: (target, from) => resolve(target, from),
  };

  /** Links go to the note on the map; pages without a house open in the workspace. */
  function follow(target, info) {
    if (!target && info.heading) {
      const wanted = fold(info.heading);
      const heading = [...text.querySelectorAll('[data-heading]')].find((x) => fold(x.textContent.trim()) === wanted);
      heading?.scrollIntoView({ block: 'start' });
      return;
    }
    const path = info.path || resolve(target, note.path);
    const id = path?.replace(/\.md$/i, '');
    if (id && model.noteById.has(id)) actions.openNote(id);
    else if (path) actions.openPath(path);
    else actions.openMissing(target);
  }

  let ticking = Promise.resolve();
  /** Writes a ticked box to the file, one after the other. The text on screen is what the change was made for. */
  function tick(line, checked) {
    const { path } = note;
    ticking = ticking.then(async () => {
      if (note?.path !== path) return;
      try {
        const now = await actions.changeFile(path, (content) => setTaskAtLine(content, line, checked), shown);
        if (note?.path === path) shown = now;
      } catch (err) {
        if (note?.path !== path) return;
        shown = null;                // the box goes back to what the file says
        await showText();
        problem.hidden = false;
        problem.textContent = t('The task could not be changed. {reason}', { reason: errorText(err) });
      }
    });
  }

  function clearText() {
    handle?.destroy();
    handle = null;
    shown = null;
    text.replaceChildren();
  }

  function showTasks() {
    const list = model.tasksOf(note.id);
    const rows = list.slice(0, MAX_TASKS).map((task) => h('p', {
      class: ['note__task', task.late && 'is-late', task.shelved && 'is-shelved'].filter(Boolean).join(' '),
      text: task.title === note.title
        ? t('Task: {when}', { when: taskWhen(task) })
        : t('{title}, {when}', { title: task.title, when: taskWhen(task) }),
    }));
    const rest = list.length - rows.length;
    if (rest > 0) rows.push(h('p', { class: 'note__meta', text: n(rest, '{n} more task', '{n} more tasks') }));
    tasks.replaceChildren(...rows);
  }

  function showFacts({ keep = false } = {}) {
    topic.textContent = model.topicByKey.get(note.topic)?.label ?? note.topic;
    title.textContent = note.title;
    title.classList.toggle('is-long', note.title.length > LONG_TITLE);
    written.textContent = note.age === null ? t('Last written: date unknown') : t('Last written {ago}', { ago: agoText(note.age) });
    showTasks();
    const neighbors = model.neighbors(note.id);
    linked.hidden = !neighbors.length;
    linkedList.set(neighbors, { keep });
    past.hidden = !note.records.length;
    pastTitle.textContent = n(note.records.length, 'History, {n} record', 'History, {n} records');
    pastList.set(note.records, { keep });
  }

  /** @returns {Promise<{ content?: string, reading?: object, reason: string }>} */
  async function fetchText(path) {
    try {
      const { content, readOnly } = unwrap(await actions.readFile(path));
      if (typeof content !== 'string') return { reason: t('The file could not be read as text.') };
      if (content === shown) return { content, reason: '' };
      return { content, readOnly, reading: await import(READING_URL), reason: '' };
    } catch (err) {
      console.warn('Could not show note:', path, err);
      return { reason: errorText(err) };
    }
  }

  function paint(content, reading, readOnly) {
    const top = scroller.scrollTop;
    const hadFocus = text.contains(document.activeElement);
    clearText();
    shown = content;
    handle = reading.renderMarkdown(text, content, ctx, {
      path: note.path, onNavigate: follow, onTag: (tag) => actions.searchFor(`#${tag}`), onTaskToggle: readOnly ? null : tick,
    });
    const properties = text.querySelector(':scope > .md-props');
    const first = [...text.children].find((x) => x !== properties);
    const heading = first?.tagName === 'H1' ? fold(first.textContent.trim()) : '';
    const shownTitle = fold(note.title);
    // the map cuts very long titles with "…"; here there is room for the whole one
    if (shownTitle.endsWith('…') && heading.startsWith(shownTitle.slice(0, -1))) title.textContent = first.textContent.trim();
    if (heading && (heading === shownTitle || (shownTitle.endsWith('…') && heading.startsWith(shownTitle.slice(0, -1))))) first.remove();
    if (!text.querySelector(':scope > :not(.md-props)')) {
      text.prepend(h('p', { class: 'note__plain', text: t('This note is still empty. Press Edit to start writing.') }));
    }
    if (properties) {
      properties.open = false;
      text.append(properties);
    }
    scroller.scrollTop = top;
    if (hadFocus) title.focus({ preventScroll: true });
  }

  async function showText() {
    const mine = ++run;
    if (shown === null) text.setAttribute('aria-busy', 'true');
    const { content, reading, readOnly, reason } = await fetchText(note.path);
    if (mine !== run) return;
    text.removeAttribute('aria-busy');
    problem.hidden = !reason;
    problem.textContent = '';
    if (reason) {
      clearText();
      problem.textContent = note.excerpt
        ? t('The full note could not be shown. {reason} A summary is below.', { reason })
        : t('The full note could not be shown. {reason}', { reason });
      if (note.excerpt) text.append(h('p', { class: 'note__plain', text: note.excerpt }));
    } else if (reading) {
      paint(content, reading, readOnly);
    }
  }

  return {
    el,
    current: () => note,
    isOpen: () => note !== null,
    open(next) {
      const fresh = note?.id !== next.id;
      note = next;
      el.hidden = false;
      if (fresh) {
        clearText();
        problem.hidden = true;
        past.open = false;
        scroller.scrollTop = 0;
      }
      showFacts();
      showText();
      title.focus({ preventScroll: true });
    },
    close() {
      run += 1;
      note = null;
      el.hidden = true;
      clearText();
    },
    /** Reads the file again; the screen is left alone if the text is the same. */
    reload() {
      if (note) showText();
    },
    /** @returns {boolean} whether the open note still exists */
    update(next) {
      model = next;
      resolve = createResolver(model);
      if (!note) return true;
      const same = model.noteById.get(note.id);
      if (!same) return false;
      note = same;
      const top = scroller.scrollTop;
      showFacts({ keep: true });
      scroller.scrollTop = top;
      showText();
      return true;
    },
  };
}
