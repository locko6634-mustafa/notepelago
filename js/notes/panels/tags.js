// Tags with their counts; a click lists the notes that carry the tag.
import { t, locale } from '../../i18n/index.js';
import { h, clear } from '../../ui/dom.js';
import { icon } from '../shell/icons.js';
import { debounce, fold } from '../core/util.js';
import { num } from '../../ui/format.js';

export function createTagsPanel(container, ws) {
  const { index } = ws;
  const filter = h('input', {
    class: 'nw-input nw-input--search',
    attrs: { type: 'search', placeholder: t('Filter tags…'), 'aria-label': t('Filter tags'), autocomplete: 'off', spellcheck: 'false' },
  });
  const list = h('ul', { class: 'tg-list scroll-thin', attrs: { 'aria-label': t('Tags') } });
  const el = h('section', { class: 'nw-panel tg-panel', attrs: { 'aria-label': t('Tags') } }, [
    h('div', { class: 'nw-panel__head' }, [h('h2', { class: 'nw-panel__title', text: t('Tags') })]),
    h('div', { class: 'sr-bar' }, [h('label', { class: 'nw-search' }, [icon('tag'), filter])]),
    list,
  ]);
  container.append(el);
  const open = new Set();
  let visible = false;
  let stale = true;

  function render() {
    stale = false;
    const q = fold(filter.value.trim().replace(/^#/, ''));
    const tags = index.tags().filter((x) => !q || fold(x.tag).includes(q));
    clear(list);
    if (!tags.length) {
      list.append(h('li', { class: 'nw-empty', text: q ? t('No matching tags.') : t('No tags yet.') }));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const { tag, count } of tags) {
      const key = tag.toLocaleLowerCase(locale());
      const isOpen = open.has(key);
      const btn = h('button', {
        class: 'tg-row',
        attrs: { type: 'button', 'aria-expanded': String(isOpen) },
        on: {
          click: () => {
            if (open.has(key)) open.delete(key);
            else open.add(key);
            render();
          },
        },
      }, [h('span', { class: 'tg-row__tag', text: `#${tag}` }), h('span', { class: 'tg-row__count', text: num(count) })]);
      const li = h('li', {}, [btn]);
      if (isOpen) {
        const sub = h('ul', { class: 'tg-notes' });
        for (const n of index.notesWithTag(tag).sort((a, b) => a.name.localeCompare(b.name, locale()))) {
          sub.append(h('li', {}, [h('button', {
            class: 'nw-link-row',
            attrs: { type: 'button', title: n.path },
            on: { click: (event) => ws.openNote(n.path, { newTab: event.ctrlKey || event.metaKey }) },
          }, [h('span', { text: n.name })])]));
        }
        li.append(sub);
      }
      frag.append(li);
    }
    list.append(frag);
  }

  filter.addEventListener('input', debounce(render, 120));
  const off = index.events.on('change', () => {
    if (visible) renderSoon();
    else stale = true;
  });
  const renderSoon = debounce(render, 300);

  return {
    el,
    /** Draws when the panel becomes visible; does nothing while hidden. */
    setVisible(on) {
      visible = on;
      if (on && stale) render();
    },
    /** With a tag: fills the filter and opens that tag (click on a #tag in the reading view). */
    focus(tag) {
      if (typeof tag === 'string' && tag) {
        filter.value = tag;
        open.add(tag.toLocaleLowerCase(locale()));
        render();
      }
      filter.focus();
    },
    destroy() {
      off();
      renderSoon.cancel();
      el.remove();
    },
  };
}
