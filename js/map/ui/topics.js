// The map as text: topics and their notes. For keyboards, screen readers and computers that cannot draw the map.
import { locale, n, t } from '../../i18n/index.js';
import { agoText, taskWhen } from '../model.js';
import { createDialog, h, keepFocus, rowButton, wirePreview } from './parts.js';

const facts = ({ count, age }) => (age === null
  ? n(count, '{n} note, {ago}', '{n} notes, {ago}', { ago: agoText(age) })
  : n(count, '{n} note, last written {ago}', '{n} notes, last written {ago}', { ago: agoText(age) }));

/** actions: openNote(id), openIsland(key) (left out when there is no scene), preview(id|null) */
export function createTopicList(model, actions) {
  const el = h('ul', { class: 'topics' });
  const open = new Set();
  let rows = new Map();        // topic → <details>

  function fill(details, topic) {
    const list = details.querySelector('.topics__notes');
    if (list.childElementCount) return;
    const age = (note) => note.age ?? Infinity;
    const newest = [...topic.notes].sort((a, b) => (age(a) === age(b) ? a.title.localeCompare(b.title, locale()) : age(a) - age(b)));
    list.append(...newest.map((note) => {
      const [task] = model.tasksOf(note.id);
      const ago = agoText(note.age);
      return h('li', {}, [rowButton({
        title: note.title,
        detail: task ? t('{ago}. Task: {when}', { ago, when: taskWhen(task) }) : ago,
        key: `note:${note.id}`,
        note: note.id,
        onClick: () => actions.openNote(note.id),
      })]);
    }));
  }

  function row(topic) {
    const go = actions.openIsland && h('button', {
      class: 'link topics__go',
      text: t('Go to island'),
      attrs: { type: 'button', 'data-key': `go:${topic.key}`, 'aria-label': t('Go to island: {name}', { name: topic.label }) },
      on: { click: () => actions.openIsland(topic.key) },
    });
    const details = h('details', { class: 'topics__item' }, [
      h('summary', { attrs: { 'data-key': `topic:${topic.key}` } }, [
        h('span', { class: 'topics__name', text: topic.label }),
        h('small', { text: facts(topic) }),
      ]),
      go,
      h('ul', { class: 'rows topics__notes' }),
    ]);
    details.addEventListener('toggle', () => {
      if (details.open) {
        open.add(topic.key);
        fill(details, topic);
      } else {
        open.delete(topic.key);
      }
    });
    if (open.has(topic.key)) {
      fill(details, topic);
      details.open = true;
    }
    rows.set(topic.key, details);
    return h('li', {}, [details]);
  }

  function render() {
    keepFocus(el, () => {
      rows = new Map();
      el.replaceChildren(...(model.topics.length ? model.topics.map(row) : [h('li', { text: t('No notes yet') })]));
    });
  }
  render();
  wirePreview(el, actions.preview);

  return {
    el,
    reveal(key) {
      const details = rows.get(key);
      if (!details) return;
      details.open = true;
      details.scrollIntoView({ block: 'start' });
      details.querySelector('summary').focus({ preventScroll: true });
    },
    update(next) {
      model = next;
      render();
    },
  };
}

export function createTopicsDialog(root, model, actions) {
  const dialog = createDialog(root, { id: 'topics', title: t('Topics'), wide: true, onClose: () => actions.preview(null) });
  const leave = (fn) => (value) => {
    dialog.close();
    fn(value);
  };
  const list = createTopicList(model, { ...actions, openNote: leave(actions.openNote), openIsland: leave(actions.openIsland) });
  dialog.body.append(list.el);
  return {
    ...dialog,
    /** key: open the list with this topic unfolded. */
    open(key) {
      dialog.open();
      if (key) list.reveal(key);
    },
    update(next) {
      const top = dialog.body.scrollTop;
      list.update(next);
      dialog.body.scrollTop = top;
    },
  };
}
