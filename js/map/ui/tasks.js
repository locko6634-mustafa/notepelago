// Bottom left corner: coming tasks. The short form shows at most two late and two coming ones, on a phone just one.
import { n, t } from '../../i18n/index.js';
import { taskWhen } from '../model.js';
import { boat, h, keepFocus, wirePreview } from './parts.js';

const EACH = 2;
const NARROW = matchMedia('(max-width: 760px)');

/** actions: openNote(id), preview(id|null), onLayoutChange() */
export function createTasks(root, model, actions) {
  let open = false;
  const list = h('ul', { class: 'tasks__list', attrs: { id: 'tasks-list' } });
  const toggle = h('button', {
    class: 'link tasks__more',
    attrs: { type: 'button', 'aria-controls': 'tasks-list' },
    on: {
      click: () => {
        open = !open;
        render();
      },
    },
  });
  const el = h('section', { class: 'tasks', attrs: { 'aria-labelledby': 'tasks-title' } }, [
    h('h2', { class: 'tasks__title', text: t('Coming up'), attrs: { id: 'tasks-title' } }),
    list,
    toggle,
  ]);
  root.append(el);
  wirePreview(list, actions.preview);

  function row(task) {
    const name = ['task', task.late && 'task--late', (task.shelved || task.days === null) && 'task--undated'].filter(Boolean).join(' ');
    return h('li', {}, [h('button', {
      class: name,
      attrs: { type: 'button', 'data-key': task.key, 'data-note': task.note.id },
      on: { click: () => actions.openNote(task.note.id) },
    }, [
      boat(),
      h('span', { class: 'task__title', text: task.title }),
      h('small', { class: 'task__due', text: taskWhen(task) }),
    ])]);
  }

  function render() {
    const late = model.tasks.filter((task) => task.late);
    const next = model.tasks.filter((task) => !task.late && !task.shelved);
    const brief = [...late.slice(0, EACH), ...next.slice(0, EACH)].slice(0, NARROW.matches ? 1 : 2 * EACH);
    const rest = model.tasks.length - brief.length;
    if (!rest) open = false;
    keepFocus(list, () => list.replaceChildren(...(open ? model.tasks : brief).map(row)));
    el.classList.toggle('is-open', open);
    el.classList.toggle('is-empty', !model.tasks.length);
    toggle.hidden = !rest;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? t('Show less') : n(rest, '{n} more task', '{n} more tasks');
    actions.onLayoutChange();
  }
  render();
  NARROW.addEventListener('change', render);

  return {
    el,
    setHidden(hidden) {
      el.hidden = hidden;
    },
    update(next) {
      model = next;
      render();
    },
  };
}
