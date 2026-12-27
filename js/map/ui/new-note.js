// New note: asks for a title and an island, creates the file, editing goes on in the notes workspace.
import { t } from '../../i18n/index.js';
import { errorText, unwrap } from '../../notes/core/util.js';
import { LOOSE } from '../layout.js';
import { newNoteFile } from './note-file.js';
import { createDialog, h } from './parts.js';

const GENERAL = { key: LOOSE, label: t('Loose notes'), folder: null };

/** actions: create(path, content): Promise, defaultFolder(): Promise<string>, onCreated(path) */
export function createNewNote(root, model, actions) {
  const dialog = createDialog(root, { id: 'new-note', title: t('New note') });
  const title = h('input', { class: 'field', attrs: { type: 'text', id: 'new-note-name', autocomplete: 'off', maxlength: 300, 'aria-describedby': 'new-note-error' } });
  const topic = h('select', { class: 'field', attrs: { id: 'new-note-topic' } });
  const error = h('p', { class: 'form__error', attrs: { id: 'new-note-error', role: 'alert' } });
  const submit = h('button', { class: 'btn', text: t('Create and write'), attrs: { type: 'submit' } });
  const form = h('form', { class: 'form' }, [
    h('label', { text: t('Title'), attrs: { for: 'new-note-name' } }), title, error,
    h('label', { text: t('Island'), attrs: { for: 'new-note-topic' } }), topic,
    submit,
  ]);
  dialog.body.append(form);

  const topics = () => (model.topicByKey.has(GENERAL.key) ? model.topics : [...model.topics, GENERAL]);

  function fillTopics(selected) {
    topic.replaceChildren(...topics().map((x) => h('option', { text: x.label, attrs: { value: x.key } })));
    topic.value = topics().some((x) => x.key === selected) ? selected : GENERAL.key;
  }
  function fail(message) {
    error.textContent = message;
    title.setAttribute('aria-invalid', 'true');
    title.focus();
  }
  function clearError() {
    error.textContent = '';
    title.removeAttribute('aria-invalid');
  }
  title.addEventListener('input', clearError);
  topic.addEventListener('change', clearError);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    clearError();
    if (!title.value.trim()) {
      fail(t('Enter a title.'));
      return;
    }
    submit.disabled = true;
    try {
      const target = topics().find((x) => x.key === topic.value) ?? GENERAL;
      const file = newNoteFile(title.value, target, {
        folder: await actions.defaultFolder(), field: model.topicField,
      });
      if (!file) {
        fail(t('This title cannot be used as a file name. Use at least one letter or number.'));
        return;
      }
      const made = unwrap(await actions.create(file.path, file.content));
      dialog.close();
      actions.onCreated(made.path || file.path);
    } catch (err) {
      fail(err.code === 'exists'
        ? t('A note with this name already exists. Choose another title.')
        : t('The note could not be created. {reason}', { reason: errorText(err) }));
    } finally {
      submit.disabled = false;
    }
  });

  return {
    ...dialog,
    open(topicKey) {
      title.value = '';
      clearError();
      fillTopics(topicKey);
      dialog.open();
      title.focus();
    },
    update(next) {
      const chosen = topic.value;
      model = next;
      if (dialog.isOpen()) fillTopics(chosen);
    },
  };
}
