// Top left corner: search box, result list and map buttons.
import { formatNumber, n, t } from '../../i18n/index.js';
import { agoText } from '../model.js';
import { createSearch } from './search.js';
import { h, wirePreview } from './parts.js';

const MAX_ROWS = 30;
const MAP_LABELS = 8;

/**
 * actions: openNote(id), openLog(query), newNote(), openTopics(), openSettings(), showAll(),
 *          preview(id|null), setResults(ids|null), onLayoutChange()
 */
export function createBar(root, model, actions) {
  let search = createSearch(model);
  let options = [];          // { el, pick }
  let active = -1;

  const input = h('input', {
    class: 'search__input',
    attrs: {
      type: 'search', placeholder: t('Search notes'), 'aria-label': t('Search notes'), autocomplete: 'off', spellcheck: 'false',
      role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'search-list', 'aria-autocomplete': 'list',
    },
  });
  const list = h('ul', { class: 'search__list', attrs: { id: 'search-list', role: 'listbox', 'aria-label': t('Search results') } });
  const hint = h('p', { class: 'search__hint' });
  const drop = h('div', { class: 'search__drop', attrs: { hidden: true } }, [list, hint]);
  const count = h('p', { class: 'sr-only', attrs: { role: 'status' } });
  const box = h('div', { class: 'search' }, [input, drop, count]);

  const button = (text, name, onClick) => h('button', { class: `bar__btn ${name}`, text, attrs: { type: 'button' }, on: { click: onClick } });
  const topics = button(t('Topics'), 'bar__btn--topics', () => actions.openTopics());
  const all = button(t('All islands'), 'bar__btn--all', () => actions.showAll());
  all.hidden = true;
  const log = button(t('Harbour log'), 'bar__btn--log', () => actions.openLog(''));
  const syncLog = () => { log.hidden = !model.records.length; };
  syncLog();
  const el = h('div', { class: 'bar', attrs: { role: 'search' } }, [
    box,
    button(t('New note'), 'bar__btn--new', () => actions.newNote()),
    log,
    topics,
    all,
    button(t('Settings'), 'bar__btn--quiet', () => actions.openSettings()),
  ]);
  root.append(el);

  const isOpen = () => !drop.hidden;

  function setActive(index) {
    options[active]?.el.setAttribute('aria-selected', 'false');
    active = index;
    const option = options[active];
    if (option) {
      option.el.setAttribute('aria-selected', 'true');
      option.el.scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', option.el.id);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
    actions.preview(option?.el.dataset.note ?? null);
  }

  function addOption({ title, detail, noteId, pick, name = '' }) {
    const row = h('li', {
      class: `row ${name}`.trim(),
      attrs: { id: `search-option-${options.length}`, role: 'option', 'aria-selected': 'false', 'data-note': noteId },
      on: { click: pick },
    }, [
      h('span', { class: 'row__title', text: title }),
      detail ? h('small', { class: 'row__detail', text: detail }) : null,
    ]);
    options.push({ el: row, pick });
    list.append(row);
  }

  /** keep: a refreshed graph keeps the active row and the scroll position. */
  function render({ keep = false } = {}) {
    const query = input.value.trim();
    if (!query) {
      collapse();
      return;
    }
    const before = keep ? options[active]?.el.dataset.note : undefined;
    const top = drop.scrollTop;
    const notes = search.findNotes(query);
    const records = search.findRecords(query);
    options = [];
    active = -1;
    list.replaceChildren();
    for (const { note, heading } of notes.slice(0, MAX_ROWS)) {
      const topic = model.topicByKey.get(note.topic)?.label ?? '';
      addOption({
        title: note.title,
        detail: heading ? t('{topic}, section: {heading}', { topic, heading }) : t('{topic}, {ago}', { topic, ago: agoText(note.age) }),
        noteId: note.id,
        pick: () => actions.openNote(note.id),
      });
    }
    if (records.length) {
      addOption({
        title: n(records.length, '{n} result in the records', '{n} results in the records'),
        detail: t('Open in the harbour log'),
        name: 'row--log',
        pick: () => {
          collapse();
          actions.openLog(query);
        },
      });
    }
    list.hidden = !options.length;
    const more = notes.length - MAX_ROWS;
    if (!notes.length) hint.textContent = t('No matching notes. Try a shorter word or look in Topics.');
    else hint.textContent = more > 0 ? n(more, '{n} more note. Add a word to narrow the search.', '{n} more notes. Add a word to narrow the search.') : '';
    hint.hidden = !hint.textContent;
    count.textContent = model.records.length
      ? t('Notes: {notes}. Records: {records}.', { notes: formatNumber(notes.length), records: formatNumber(records.length) })
      : t('Notes: {notes}.', { notes: formatNumber(notes.length) });
    drop.hidden = false;
    box.classList.add('is-open');
    input.setAttribute('aria-expanded', 'true');
    drop.scrollTop = keep ? top : 0;
    if (before) setActive(options.findIndex((o) => o.el.dataset.note === before));
    actions.setResults(notes.slice(0, MAP_LABELS).map((hit) => hit.note.id));
    actions.onLayoutChange();
  }

  function collapse() {
    if (!isOpen()) return;
    setActive(-1);
    drop.hidden = true;
    box.classList.remove('is-open');
    input.setAttribute('aria-expanded', 'false');
    count.textContent = '';
    actions.setResults(null);
    actions.onLayoutChange();
  }

  input.addEventListener('input', () => render());
  input.addEventListener('click', () => {
    if (!isOpen()) render();
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      if (!isOpen()) render();
      else if (options.length && active < 0) setActive(step > 0 ? 0 : options.length - 1);
      else if (options.length) setActive((active + step + options.length) % options.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!isOpen()) render();
      else options[Math.max(0, active)]?.pick();
    } else if (event.key === 'Tab') {
      collapse();
    }
  });
  // pressing a row keeps focus in the search box; picking closes the list
  drop.addEventListener('pointerdown', (event) => event.preventDefault());
  document.addEventListener('pointerdown', (event) => {
    if (!box.contains(event.target) && !event.target.closest?.('.map-label')) collapse();
  });
  wirePreview(list, actions.preview);

  return {
    el,
    drop,
    isOpen,
    collapse,
    focus() {
      input.focus();
      input.select();
    },
    searchFor(text) {
      input.value = text;
      input.focus();
      render();
    },
    /** Esc: closes the list and clears the word. */
    clear() {
      collapse();
      input.value = '';
    },
    setAway(away) {
      if (!away && document.activeElement === all) topics.focus({ preventScroll: true });
      all.hidden = !away;
    },
    update(next) {
      model = next;
      search = createSearch(model);
      syncLog();
      if (isOpen()) render({ keep: true });
    },
  };
}
