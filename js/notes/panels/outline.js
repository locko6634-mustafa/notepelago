// Outline: headings of the active view; a click scrolls to the heading.
import { t } from '../../i18n/index.js';
import { h, clear } from '../../ui/dom.js';

export function createOutlinePanel(container, ws) {
  const list = h('ul', { class: 'ol-list scroll-thin', attrs: { 'aria-label': t('Outline') } });
  const el = h('section', { class: 'nw-panel ol-panel', attrs: { 'aria-label': t('Outline') } }, [
    h('div', { class: 'nw-panel__head' }, [h('h2', { class: 'nw-panel__title', text: t('Outline') })]),
    list,
  ]);
  container.append(el);
  let items = [];
  let visible = false;
  let stale = true;

  function render() {
    stale = false;
    clear(list);
    if (!items.length) {
      list.append(h('li', { class: 'nw-empty', text: t('This note has no headings.') }));
      return;
    }
    const min = Math.min(...items.map((i) => i.level));
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const btn = h('button', {
        class: 'ol-row',
        attrs: { type: 'button', title: t('Line {line}', { line: Number(it.line) + 1 }) },
        on: { click: () => ws.scrollActiveTo(it.line, it.text) },
      }, [h('span', { text: it.text })]);
      btn.style.setProperty('--lvl', String(it.level - min));
      frag.append(h('li', {}, [btn]));
    }
    list.append(frag);
  }

  return {
    el,
    setItems(next) {
      items = Array.isArray(next) ? next : [];
      stale = true;
      if (visible) render();
    },
    setVisible(on) {
      visible = on;
      if (on && stale) render();
    },
    destroy() {
      el.remove();
    },
  };
}
