// Shared parts of the interface: dialog, list that grows in pages, focus keeping, boat icon.
import { t } from '../../i18n/index.js';
import { h } from '../../ui/dom.js';

export { h };

/** List button with a title and a small line of details below it. */
export function rowButton({ title, detail, key, note, onClick }) {
  return h('button', {
    class: 'row',
    attrs: { type: 'button', 'data-key': key, 'data-note': note },
    on: { click: onClick },
  }, [
    h('span', { class: 'row__title', text: title }),
    detail ? h('small', { class: 'row__detail', text: detail }) : null,
  ]);
}

/**
 * Native <dialog>. Esc or a press outside closes it; the browser returns focus to the opener.
 * @returns {{ el: HTMLDialogElement, body: HTMLElement, open(): void, close(): void, isOpen(): boolean }}
 */
export function createDialog(root, { id, title, wide = false, onClose }) {
  const body = h('div', { class: 'sheet__body' });
  const el = h('dialog', { class: wide ? 'sheet sheet--wide' : 'sheet', attrs: { id, 'aria-labelledby': `${id}-title` } }, [
    h('div', { class: 'sheet__in' }, [
      h('div', { class: 'sheet__head' }, [
        h('h2', { class: 'sheet__title', text: title, attrs: { id: `${id}-title` } }),
        h('button', { class: 'link', text: t('Close'), attrs: { type: 'button' }, on: { click: () => el.close() } }),
      ]),
      body,
    ]),
  ]);
  el.addEventListener('pointerdown', (event) => {
    if (event.target === el) el.close();
  });
  if (onClose) el.addEventListener('close', onClose);
  root.append(el);
  return {
    el,
    body,
    open() {
      if (!el.open) el.showModal();
    },
    close() {
      if (el.open) el.close();
    },
    isOpen: () => el.open,
  };
}

/** If focus was inside a list that is rebuilt, it returns to the row with the same key. */
export function keepFocus(container, rebuild) {
  const active = document.activeElement;
  const key = container.contains(active) ? active.dataset.key : undefined;
  rebuild();
  if (key === undefined || container.contains(document.activeElement)) return;
  const same = [...container.querySelectorAll('[data-key]')].find((el) => el.dataset.key === key);
  same?.focus({ preventScroll: true });
}

/** Shows a long list in pages of `size` rows. more(count) is the text of the button that adds the next page. */
export function createPagedList({ size, row, more: moreText, className = 'rows' }) {
  const list = h('ul', { class: className });
  const more = h('button', { class: 'link rows-more', attrs: { type: 'button' }, on: { click: () => showMore() } });
  const el = h('div', {}, [list, more]);
  let items = [];
  let shown = 0;

  function append(count) {
    const part = items.slice(shown, shown + count);
    list.append(...part.map((item) => h('li', {}, [row(item)])));
    shown += part.length;
    const left = items.length - shown;
    more.hidden = left <= 0;
    more.textContent = moreText(Math.min(size, left));
  }

  function showMore() {
    const first = shown;
    append(size);
    list.children[first]?.querySelector('button')?.focus();
  }

  return {
    el,
    /** keep: a refresh keeps as many rows open as the user had. */
    set(next, { keep = false } = {}) {
      const count = keep ? Math.max(size, shown) : size;
      keepFocus(list, () => {
        items = next;
        shown = 0;
        list.replaceChildren();
        append(count);
      });
    },
  };
}

/** Shows the note of the hovered or focused row on the map. */
export function wirePreview(el, preview) {
  let last = null;
  const show = (id) => {
    if (id === last) return;
    last = id;
    preview(id);
  };
  const noteOf = (event) => event.target.closest?.('[data-note]')?.dataset.note ?? null;
  el.addEventListener('pointerover', (event) => show(noteOf(event)));
  el.addEventListener('pointerleave', () => show(null));
  el.addEventListener('focusin', (event) => show(noteOf(event)));
  el.addEventListener('focusout', () => show(null));
}

const SVG = 'http://www.w3.org/2000/svg';
const BOAT = [
  ['boat__main', 'M12 2v19H4C8 15 11 9 12 2z'],
  ['boat__jib', 'M13.5 6c3 4 5 9 5.5 15h-5.5z'],
  ['boat__hull', 'M2 22.5h20l-3 4.5H6z'],
];

export function boat() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'boat');
  svg.setAttribute('viewBox', '0 0 24 28');
  svg.setAttribute('aria-hidden', 'true');
  for (const [name, d] of BOAT) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('class', name);
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
