// Bookmarks: a list of notes kept in the settings, managed by a command and the context menu.
import { t } from '../../i18n/index.js';
import { h, clear } from '../../ui/dom.js';
import { icon } from '../shell/icons.js';
import { noteName } from '../core/util.js';

export function createBookmarksPanel(container, ws) {
  const list = h('ul', { class: 'bm-list scroll-thin', attrs: { 'aria-label': t('Bookmarks') } });
  const el = h('section', { class: 'nw-panel bm-panel', attrs: { 'aria-label': t('Bookmarks') } }, [
    h('div', { class: 'nw-panel__head' }, [h('h2', { class: 'nw-panel__title', text: t('Bookmarks') })]),
    list,
  ]);
  container.append(el);

  function render() {
    clear(list);
    const items = ws.bookmarks();
    if (!items.length) {
      list.append(h('li', { class: 'nw-empty', text: t('No bookmarks yet. Open a note and choose “Add or remove bookmark” in the command palette.') }));
      return;
    }
    for (const path of items) {
      const exists = ws.index.exists(path);
      list.append(h('li', { class: 'bm-item' }, [
        h('button', {
          class: `nw-link-row${exists ? '' : ' is-missing'}`,
          attrs: { type: 'button', title: exists ? path : t('{path} (not found)', { path }) },
          on: { click: (event) => exists && ws.openNote(path, { newTab: event.ctrlKey || event.metaKey }) },
        }, [icon('bookmark', 1.4), h('span', { text: noteName(path) })]),
        h('button', {
          class: 'nw-icon-btn nw-icon-btn--sm',
          attrs: { type: 'button', 'aria-label': t('Remove bookmark: {name}', { name: noteName(path) }), title: t('Remove bookmark') },
          on: { click: () => ws.toggleBookmark(path) },
        }, [icon('close')]),
      ]));
    }
  }

  render();
  const off = ws.onBookmarks(render);
  const offIdx = ws.index.events.on('change', ({ added, removed }) => {
    if (added.length || removed.length) render();
  });
  return {
    el,
    render,
    focus() {
      list.querySelector('button')?.focus();
    },
    destroy() {
      off();
      offIdx();
      el.remove();
    },
  };
}
