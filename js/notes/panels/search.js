// Search in all notes (vault.search), matches grouped by file.
import { t, n } from '../../i18n/index.js';
import { h, clear } from '../../ui/dom.js';
import { icon } from '../shell/icons.js';
import { debounce, errorText, noteName, unwrap } from '../core/util.js';
import { num } from '../../ui/format.js';

const MAX_LINE = 160;

export function createSearchPanel(container, ws) {
  const opts = { caseSensitive: false, wholeWord: false, regex: false };
  const input = h('input', {
    class: 'nw-input nw-input--search',
    attrs: { type: 'search', placeholder: t('Search in notes…'), 'aria-label': t('Search in notes'), autocomplete: 'off', spellcheck: 'false' },
  });
  const toggle = (key, name, label) => {
    const b = h('button', {
      class: 'nw-toggle',
      attrs: { type: 'button', 'aria-pressed': 'false', 'aria-label': label, title: label },
      on: {
        click: () => {
          opts[key] = !opts[key];
          b.setAttribute('aria-pressed', String(opts[key]));
          run();
        },
      },
    }, [icon(name)]);
    return b;
  };
  const status = h('p', { class: 'sr-summary', attrs: { role: 'status', 'aria-live': 'polite' } });
  const results = h('div', { class: 'sr-results scroll-thin' });
  const el = h('section', { class: 'nw-panel sr-panel', attrs: { 'aria-label': t('Search') } }, [
    h('div', { class: 'nw-panel__head' }, [h('h2', { class: 'nw-panel__title', text: t('Search') })]),
    h('div', { class: 'sr-bar' }, [
      h('label', { class: 'nw-search' }, [icon('search'), input]),
      h('div', { class: 'sr-toggles', attrs: { role: 'group', 'aria-label': t('Search options') } }, [
        toggle('caseSensitive', 'caseSensitive', t('Match case')),
        toggle('wholeWord', 'wholeWord', t('Whole word')),
        toggle('regex', 'regex', t('Regular expression')),
      ]),
    ]),
    status,
    results,
  ]);
  container.append(el);

  let seq = 0;
  async function run() {
    const q = input.value;
    const my = ++seq;
    if (!q.trim()) {
      clear(results);
      status.textContent = '';
      return;
    }
    status.textContent = t('Searching…');
    let res;
    try {
      res = unwrap(await ws.vault.search(q, { ...opts, limit: 300 }));
    } catch (err) {
      if (my !== seq) return;
      clear(results);
      status.textContent = err.code === 'invalid' ? t('The regular expression is not valid.') : t('The search failed. {reason}', { reason: errorText(err) });
      return;
    }
    if (my !== seq) return;
    render(res.results || [], res.truncated);
  }
  const runSoon = debounce(run, 220);
  input.addEventListener('input', runSoon);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runSoon.flush();
      results.querySelector('.sr-match')?.focus();
    }
  });

  function render(list, truncated) {
    clear(results);
    const total = list.reduce((sum, r) => sum + r.matches.length, 0);
    const files = n(list.length, '{n} file', '{n} files');
    if (!list.length) status.textContent = t('No matches.');
    else if (truncated) status.textContent = n(total, '{n} match in {files} (first results)', '{n} matches in {files} (first results)', { files });
    else status.textContent = n(total, '{n} match in {files}', '{n} matches in {files}', { files });
    const frag = document.createDocumentFragment();
    for (const r of list) {
      const body = h('ul', { class: 'sr-matches' });
      for (const m of r.matches.slice(0, 20)) body.append(h('li', {}, [matchButton(r.path, m)]));
      if (r.matches.length > 20) body.append(h('li', { class: 'sr-more', text: n(r.matches.length - 20, '{n} more match', '{n} more matches') }));
      const details = h('details', { class: 'sr-file', attrs: { open: true } }, [
        h('summary', { class: 'sr-file__head' }, [
          h('span', { class: 'sr-file__name', text: noteName(r.path) }),
          h('span', { class: 'sr-file__count', text: num(r.matches.length) }),
        ]),
        h('p', { class: 'sr-file__path', text: r.path }),
        body,
      ]);
      frag.append(details);
    }
    results.append(frag);
  }

  function matchButton(path, m) {
    const text = m.text || '';
    const col = Math.max(0, (Number(m.col) || 1) - 1); // columns start at 1
    const start = Math.max(0, col - 50);
    const pre = (start > 0 ? '…' : '') + text.slice(start, col);
    const hit = text.slice(col, col + m.length);
    const post = text.slice(col + m.length, col + m.length + MAX_LINE - (col - start));
    return h('button', {
      class: 'sr-match',
      attrs: { type: 'button', title: t('Line {line}', { line: m.line }) },
      on: { click: (event) => ws.openNote(path, { line: m.line, newTab: event.ctrlKey || event.metaKey }) },
    }, [
      h('span', { class: 'sr-match__line', text: String(m.line) }),
      h('span', { class: 'sr-match__text' }, [document.createTextNode(pre), h('mark', { text: hit }), document.createTextNode(post)]),
    ]);
  }

  results.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const all = [...results.querySelectorAll('.sr-match')];
    const i = all.indexOf(document.activeElement);
    if (i === -1) return;
    event.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1)))].focus();
  });

  return {
    el,
    focus(query) {
      if (typeof query === 'string' && query) {
        input.value = query;
        run();
      }
      input.focus();
      input.select();
    },
    destroy() {
      runSoon.cancel();
      el.remove();
    },
  };
}
