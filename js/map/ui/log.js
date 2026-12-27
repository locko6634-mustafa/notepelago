// Harbour log: records written by machines, newest first.
import { n, t } from '../../i18n/index.js';
import { dayLong } from '../../ui/format.js';
import { dayMs } from '../model.js';
import { createDialog, createPagedList, h, rowButton } from './parts.js';
import { createSearch } from './search.js';

const PAGE = 60;

export const recordRow = (record, onClick) => rowButton({
  title: record.title,
  detail: dayMs(record.date) === null ? t('date unknown') : dayLong(record.date),
  key: record.id,
  onClick,
});

/** actions: openPath(path) */
export function createLog(root, model, actions) {
  let search = null;
  const input = h('input', {
    class: 'field', attrs: { type: 'search', placeholder: t('Search the records'), 'aria-label': t('Search the records'), autocomplete: 'off', spellcheck: 'false' },
  });
  const status = h('p', { class: 'sheet__note', attrs: { role: 'status' } });
  const dialog = createDialog(root, { id: 'log', title: t('Harbour log'), wide: true });
  const list = createPagedList({
    size: PAGE,
    more: (count) => n(count, 'Show {n} more record', 'Show {n} more records'),
    row: (record) => recordRow(record, () => {
      dialog.close();
      actions.openPath(record.path);
    }),
  });
  dialog.body.append(list.el);
  dialog.body.before(h('div', { class: 'sheet__tools' }, [input, status]));

  function render(options) {
    search ??= createSearch(model);
    const found = search.findRecords(input.value);
    if (!model.records.length) status.textContent = t('There are no records yet.');
    else if (!found.length) status.textContent = t('No matching records. Try a shorter word.');
    else status.textContent = input.value.trim()
      ? n(found.length, '{n} result', '{n} results') : n(found.length, '{n} record, newest first', '{n} records, newest first');
    list.set(found, options);
  }
  input.addEventListener('input', () => {
    render();
    dialog.body.scrollTop = 0;
  });

  return {
    ...dialog,
    open(query = '') {
      input.value = query;
      render();
      dialog.open();
      dialog.body.scrollTop = 0;
      input.focus();
    },
    update(next) {
      model = next;
      search = null;
      if (!dialog.isOpen()) return;
      const top = dialog.body.scrollTop;
      render({ keep: true });
      dialog.body.scrollTop = top;
    },
  };
}
