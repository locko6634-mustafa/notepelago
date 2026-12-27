// First launch, or the remembered folder is gone: choose a folder or try the sample notes.
import { LANGUAGES, getLanguage, setLanguage, t } from './i18n/index.js';
import { h } from './ui/dom.js';

const { folder, settings } = window.notepelago;
const root = document.getElementById('welcome');
const status = h('p', { class: 'welcome__status', attrs: { role: 'status' } });

async function run(start) {
  const buttons = root.querySelectorAll('button, select');
  buttons.forEach((b) => { b.disabled = true; });
  status.textContent = t('Reading your notes…');
  const result = await start().catch((err) => ({ ok: false, message: err.message }));
  if (result?.ok) return;                       // the main process opens the map in this window
  buttons.forEach((b) => { b.disabled = false; });
  status.textContent = result?.cancelled ? '' : t('This folder could not be opened. Check that it exists and that you may read it, then try again.');
}

function render({ missing, found }) {
  document.documentElement.lang = getLanguage();
  const language = h('select', { class: 'welcome__language', attrs: { 'aria-label': t('Language') } },
    Object.entries(LANGUAGES).map(([key, name]) => h('option', { text: name, attrs: { value: key, selected: key === getLanguage() } })));
  language.addEventListener('change', async () => {
    setLanguage(language.value);
    await settings.set({ language: getLanguage() });
    render({ missing, found });
    root.querySelector('select').focus();
  });

  status.textContent = missing ? t('The folder you used last is no longer there: {path}', { path: missing }) : '';
  root.replaceChildren(...[
    language,
    h('img', { class: 'welcome__icon', attrs: { src: 'assets/icon.svg', alt: '', width: 96, height: 96 } }),
    h('h1', { text: 'Notepelago' }),
    h('p', { class: 'welcome__lead', text: t('Your notes as a group of islands. Every topic is an island, every note is a house, and a house never moves by itself.') }),
    h('div', { class: 'welcome__acts' }, [
      h('button', { class: 'welcome__btn welcome__btn--main', text: t('Choose your notes folder'), attrs: { type: 'button' }, on: { click: () => run(() => folder.choose()) } }),
      h('button', { class: 'welcome__btn', text: t('Try it with sample notes'), attrs: { type: 'button' }, on: { click: () => run(() => folder.samples()) } }),
    ]),
    status,
    found.length ? h('section', { class: 'welcome__found', attrs: { 'aria-labelledby': 'found' } }, [
      h('h2', { text: t('Obsidian vaults on this computer'), attrs: { id: 'found' } }),
      h('ul', {}, found.map((v, i) => h('li', {}, [h('button', { attrs: { type: 'button' }, on: { click: () => run(() => folder.open(i)) } }, [
        h('span', { text: v.name }), h('small', { text: v.path }),
      ])]))),
    ]) : null,
    h('p', { class: 'welcome__note', text: t('Any folder of Markdown files works. Nothing leaves this computer, and a file only changes when you edit it here.') }),
  ].filter(Boolean));
}

const values = await settings.get().catch(() => ({}));
setLanguage(values.language);
render(await folder.get());
