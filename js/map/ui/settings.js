// Settings of the map. Settings for writing live in the notes workspace.
import { LANGUAGES, getLanguage, t } from '../../i18n/index.js';
import { createDialog, h } from './parts.js';

const SWITCHES = [
  { key: 'lowPower', label: t('Low power'), detail: t('Draws the map with less detail and less often.') },
  { key: 'background', label: t('Keep moving in the background'), detail: t('Sea and boats move while the window is behind others.') },
  { key: 'paused', label: t('Stop movement'), detail: t('Sea and boats stand still.') },
];

/**
 * actions: read(): Promise<object>, change(key, on): Promise, setLanguage(value): Promise<boolean> (false: cancelled),
 *          folder: { get(): Promise<{ name }>, choose(): Promise<{ ok, cancelled? }> } | undefined
 */
export function createSettings(root, actions) {
  const dialog = createDialog(root, { id: 'settings', title: t('Settings') });
  const error = h('p', { class: 'form__error', attrs: { role: 'alert' } });
  const boxes = new Map();
  const failed = (err) => { error.textContent = t('The setting could not be saved. {reason}', { reason: err.message }); };

  const rows = SWITCHES.map(({ key, label, detail }) => {
    const box = h('input', { attrs: { type: 'checkbox', id: `setting-${key}`, 'aria-describedby': `setting-${key}-detail` } });
    box.addEventListener('change', async () => {
      error.textContent = '';
      try {
        await actions.change(key, box.checked);
      } catch (err) {
        failed(err);
      }
    });
    boxes.set(key, box);
    return h('div', { class: 'switch' }, [
      box,
      h('label', { text: label, attrs: { for: `setting-${key}` } }),
      h('small', { text: detail, attrs: { id: `setting-${key}-detail` } }),
    ]);
  });

  const language = h('select', { class: 'field', attrs: { id: 'setting-language' } },
    Object.entries(LANGUAGES).map(([value, name]) => h('option', { text: name, attrs: { value, lang: value } })));
  language.addEventListener('change', async () => {
    error.textContent = '';
    language.disabled = true;
    try {
      if (!await actions.setLanguage(language.value)) language.value = getLanguage();
    } catch (err) {
      language.value = getLanguage();
      failed(err);
    } finally {
      language.disabled = false;
    }
  });

  const folderName = h('p', { class: 'setting__value', attrs: { id: 'setting-folder' } });
  const change = h('button', { class: 'btn btn--plain', text: t('Change folder'), attrs: { type: 'button', 'aria-describedby': 'setting-folder' } });
  change.addEventListener('click', async () => {
    error.textContent = '';
    change.disabled = true;
    try {
      const result = await actions.folder.choose();
      if (!result?.ok && !result?.cancelled) error.textContent = t('The folder could not be changed.');
    } catch (err) {
      console.warn('Could not change the folder:', err);
      error.textContent = t('The folder could not be changed.');
    } finally {
      change.disabled = false;
    }
  });

  dialog.body.append(
    h('div', { class: 'setting' }, [h('label', { text: t('Language'), attrs: { for: 'setting-language' } }), language]),
    ...(actions.folder ? [h('div', { class: 'setting' }, [h('h3', { text: t('Notes folder') }), folderName, change])] : []),
    ...rows,
    error,
    h('p', { class: 'sheet__note', text: t('Text size, saving and default folders are in the settings of the notes workspace.') }),
  );

  return {
    ...dialog,
    async open() {
      error.textContent = '';
      language.value = getLanguage();
      const [values, folder] = await Promise.all([actions.read().catch(() => ({})), actions.folder?.get().catch(() => null)]);
      for (const [key, box] of boxes) box.checked = values[key] === true;
      folderName.textContent = folder?.name ?? '';
      dialog.open();
    },
  };
}
