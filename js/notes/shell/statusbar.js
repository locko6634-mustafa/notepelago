// Status bar: backlink count, words and characters, line and column, save state, mode.
import { t, n } from '../../i18n/index.js';
import { h } from '../../ui/dom.js';
import { num } from '../../ui/format.js';

const MODE_LABEL = { source: t('Source'), reading: t('Reading'), split: t('Split') };

export function createStatusBar(container, { onModeClick, onBacklinksClick }) {
  const backlinks = h('button', { class: 'sb-item sb-btn', attrs: { type: 'button', title: t('Backlinks') }, on: { click: () => onBacklinksClick() } });
  const words = h('span', { class: 'sb-item' });
  const pos = h('span', { class: 'sb-item sb-item--pos' });
  const save = h('span', { class: 'sb-item sb-save' });
  const mode = h('button', { class: 'sb-item sb-btn', attrs: { type: 'button', title: t('Change mode (Ctrl+E)') }, on: { click: () => onModeClick() } });
  const el = h('footer', { class: 'nw-status', attrs: { 'aria-label': t('Status bar') } }, [backlinks, words, pos, save, mode]);
  container.append(el);

  return {
    el,
    clear() {
      for (const x of [backlinks, words, pos, save, mode]) x.hidden = true;
    },
    setStats(s) {
      if (!s) {
        words.hidden = true;
        pos.hidden = true;
        return;
      }
      words.hidden = false;
      pos.hidden = false;
      const counts = `${n(s.words, '{n} word', '{n} words')} · ${n(s.chars, '{n} character', '{n} characters')}`;
      words.textContent = s.selection ? t('Selection: {counts}', { counts }) : counts;
      pos.textContent = t('Line {line}, column {column}', { line: num(s.line), column: num(s.col) });
    },
    setSave(state) {
      save.hidden = !state;
      save.dataset.state = state || '';
      save.textContent = { saved: t('Saved'), dirty: t('Unsaved changes'), readonly: t('Read only'), saving: t('Saving…') }[state] || '';
    },
    setMode(m) {
      mode.hidden = !m;
      mode.textContent = MODE_LABEL[m] || '';
    },
    setBacklinks(count) {
      backlinks.hidden = count === null;
      backlinks.textContent = n(count || 0, '{n} backlink', '{n} backlinks');
    },
  };
}
