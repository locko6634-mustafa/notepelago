// New task for the open note: one line of text and a date.
import { t } from '../../i18n/index.js';
import { errorText } from '../../notes/core/util.js';
import { createDialog, h } from './parts.js';

const pad = (v) => String(v).padStart(2, '0');
const tomorrow = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** actions: add(note, title, day): Promise */
export function createNewTask(root, actions) {
  let note = null;
  const dialog = createDialog(root, { id: 'new-task', title: t('New task') });
  const title = h('input', { class: 'field', attrs: { type: 'text', id: 'new-task-name', autocomplete: 'off', maxlength: 300, 'aria-describedby': 'new-task-error' } });
  const day = h('input', { class: 'field', attrs: { type: 'date', id: 'new-task-day', max: '9999-12-31', 'aria-describedby': 'new-task-hint' } });
  const error = h('p', { class: 'form__error', attrs: { id: 'new-task-error', role: 'alert' } });
  const hint = h('p', { class: 'sheet__note', attrs: { id: 'new-task-hint' } });
  const submit = h('button', { class: 'btn', text: t('Add task'), attrs: { type: 'submit' } });
  const form = h('form', { class: 'form', attrs: { novalidate: true } }, [
    h('label', { text: t('What has to be done?'), attrs: { for: 'new-task-name' } }), title,
    h('label', { text: t('Until when?'), attrs: { for: 'new-task-day' } }), day,
    error, hint, submit,
  ]);
  dialog.body.append(form);

  const clearError = () => {
    error.textContent = '';
    title.removeAttribute('aria-invalid');
  };
  title.addEventListener('input', clearError);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    clearError();
    if (!title.value.trim()) {
      error.textContent = t('Write what has to be done.');
      title.setAttribute('aria-invalid', 'true');
      title.focus();
      return;
    }
    if (!day.value) {
      error.textContent = t('Choose a date. Tasks without a date do not get a boat.');
      day.focus();
      return;
    }
    submit.disabled = true;
    try {
      await actions.add(note, title.value, day.value);
      dialog.close();
    } catch (err) {
      error.textContent = t('The task could not be added. {reason}', { reason: errorText(err) });
    } finally {
      submit.disabled = false;
    }
  });

  return {
    ...dialog,
    open(target) {
      note = target;
      title.value = '';
      day.value = tomorrow();
      clearError();
      hint.textContent = t('It is written at the end of “{name}” as a line with a box and a date, and a boat sets sail on the map.', { name: note.title });
      dialog.open();
      title.focus();
    },
  };
}
