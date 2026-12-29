// Help: what the things on the map mean, and the keys.
import { t } from '../../i18n/index.js';
import { createDialog, h } from './parts.js';

const MARKS = [
  [t('Island'), t('A topic. Every folder with notes becomes one; notes without a folder of their own share one island.')],
  [t('House'), t('A note. It keeps its place. The more links a note has, the bigger its house.')],
  [t('Light in the windows'), t('Written recently.')],
  [t('Fog'), t('Nobody has touched this topic for a long time.')],
  [t('Sailing boat'), t('An open task with a date. It comes closer as the day approaches and turns red when it is late.')],
  [t('Dashed line on the water'), t('Topics whose notes link to each other.')],
];

const KEYS = [
  [t('On the map')],
  ['/', t('Search')],
  ['Ctrl+N', t('New note')],
  ['Ctrl+E', t('Edit the open note')],
  ['← → ↑ ↓', t('Turn the map')],
  ['Shift + ← → ↑ ↓', t('Move the map')],
  ['+ −', t('Zoom the map')],
  ['Esc', t('One step back')],
  [t('Everywhere')],
  ['Ctrl+O', t('Open a note by name')],
  ['Ctrl+P', t('All commands')],
  ['Ctrl+= Ctrl+− Ctrl+0', t('Larger, smaller and normal text')],
  ['F1', t('This help')],
  [t('While writing')],
  ['Ctrl+E', t('Switch between writing and reading')],
  ['Ctrl+Shift+F', t('Search in all notes')],
  ['Ctrl+Enter', t('Task box on or off')],
  ['Ctrl+M', t('Let Tab leave the text instead of indenting')],
  ['Esc', t('Back to the map')],
];

export function createHelp(root) {
  const dialog = createDialog(root, { id: 'help', title: t('Help'), wide: true });
  const groups = [];
  for (const [key, text] of KEYS) {
    if (!text) groups.push(h('h3', { class: 'help__part', text: key }), h('dl', { class: 'help__keys' }));
    else groups.at(-1).append(h('div', {}, [h('dt', {}, [h('kbd', { text: key })]), h('dd', { text })]));
  }
  dialog.body.append(
    h('h3', { class: 'help__part', text: t('What you see') }),
    h('dl', { class: 'help__marks' }, MARKS.map(([name, text]) => h('div', {}, [h('dt', { text: name }), h('dd', { text })]))),
    ...groups,
  );
  return dialog;
}
