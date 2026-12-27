// Settings dialog of the workspace: daily notes, templates, editor and power use.
import { t } from '../../i18n/index.js';
import { h } from '../../ui/dom.js';
import { modal } from '../shell/dialogs.js';
import { formatDate } from '../core/util.js';

const FIELDS = [
  { section: t('Daily notes and templates') },
  { key: 'dailyFolder', label: t('Daily notes folder'), type: 'text' },
  { key: 'dailyFormat', label: t('Daily note name format'), type: 'text' },
  { key: 'dailyTemplate', label: t('Daily note template (path, optional)'), type: 'text' },
  { key: 'templatesFolder', label: t('Templates folder'), type: 'text' },
  { key: 'newNoteFolder', label: t('Folder for new notes (empty: top level)'), type: 'text' },
  { section: t('Editor') },
  { key: 'fontSize', label: t('Font size (px)'), type: 'number', min: 11, max: 28 },
  { key: 'lineNumbers', label: t('Line numbers'), type: 'checkbox' },
  { key: 'foldGutter', label: t('Fold headings and indents'), type: 'checkbox' },
  { key: 'readableLineLength', label: t('Readable line length'), type: 'checkbox' },
  { key: 'spellcheck', label: t('Spell check'), type: 'checkbox' },
  { key: 'autosaveMs', label: t('Autosave delay (ms)'), type: 'number', min: 300, max: 30000, step: 100 },
  { key: 'defaultMode', label: t('Default mode'), type: 'select', options: [['source', t('Source')], ['reading', t('Reading')], ['split', t('Split')]] },
  { section: t('Performance') },
  { key: 'lowPower', label: t('Low power mode (less map animation)'), type: 'checkbox' },
];

export async function openSettings(ws) {
  const values = ws.settings.values;
  const inputs = new Map();
  const body = h('div', { class: 'st scroll-thin' });
  let group = null;
  for (const f of FIELDS) {
    if (f.section) {
      group = h('fieldset', { class: 'st-group' }, [h('legend', { class: 'st-group__title', text: f.section })]);
      body.append(group);
      continue;
    }
    const id = `st-${f.key}`;
    let input;
    if (f.type === 'checkbox') {
      input = h('input', { attrs: { type: 'checkbox', id } });
      input.checked = Boolean(values[f.key]);
    } else if (f.type === 'select') {
      input = h('select', { class: 'nw-input', attrs: { id } }, f.options.map(([v, l]) => h('option', { text: l, attrs: { value: v } })));
      input.value = values[f.key] || f.options[0][0];
    } else {
      input = h('input', { class: 'nw-input', attrs: { type: f.type, id, min: f.min, max: f.max, step: f.step, spellcheck: 'false', autocomplete: 'off' } });
      input.value = values[f.key] ?? '';
    }
    inputs.set(f.key, { input, f });
    const example = (format) => t('Tokens: YYYY, MM, DD, HH, mm. Example: {example}', { example: formatDate(new Date(), format || 'YYYY-MM-DD') });
    const noteText = f.key === 'dailyFormat' ? example(values.dailyFormat) : f.note;
    const note = noteText ? h('span', { class: 'st-note', text: noteText }) : null;
    if (f.key === 'dailyFormat') {
      input.addEventListener('input', () => {
        note.textContent = example(input.value);
      });
    }
    group.append(h('div', { class: `st-row${f.type === 'checkbox' ? ' st-row--check' : ''}` }, [
      h('label', { class: 'st-row__label', text: f.label, attrs: { for: id } }),
      input,
      note,
    ]));
  }

  const res = await modal({
    title: t('Settings'),
    body,
    className: 'nw-dialog--wide',
    buttons: [
      { label: t('Cancel'), value: null },
      {
        label: t('Save'),
        kind: 'primary',
        value: () => {
          const patch = {};
          for (const [key, { input, f }] of inputs) {
            if (f.type === 'checkbox') patch[key] = input.checked;
            else if (f.type === 'number') {
              const n = Number(input.value);
              patch[key] = Number.isFinite(n) ? Math.min(f.max ?? n, Math.max(f.min ?? n, n)) : values[key];
            } else patch[key] = input.value.trim();
          }
          return patch;
        },
      },
    ],
  });
  if (!res) return;
  ws.settings.set(res);
  ws.settings.flush();
  ws.toast(t('Settings saved.'));
}
