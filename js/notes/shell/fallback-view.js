// Fallback note view: implements the editor's `view` interface on a plain <textarea> when the
// real editor (js/notes/editor) fails to load. Autosave, conflict strip and read only mode included.
import { t, getLanguage } from '../../i18n/index.js';
import { heading } from '../../graph/markdown.js';
import { h } from '../../ui/dom.js';
import { createEmitter, debounce, errorText, unwrap } from '../core/util.js';

export function createFallbackView(container, ctx) {
  const ev = createEmitter();
  const strip = h('div', { class: 'fv-strip', attrs: { hidden: true, role: 'status' } });
  const area = h('textarea', {
    class: 'fv-area scroll-thin',
    attrs: { spellcheck: String(Boolean(ctx.settings.spellcheck)), 'aria-label': t('Note text'), lang: getLanguage() },
  });
  const reading = h('div', { class: 'fv-reading scroll-thin', attrs: { hidden: true, tabindex: '0' } });
  const root = h('div', { class: 'fv' }, [strip, area, reading]);
  container.append(root);

  const state = { path: null, sha: null, saved: '', readOnly: false, mode: 'source', saving: null };

  const dirty = () => !state.readOnly && area.value !== state.saved;
  const lines = () => area.value.split('\n');

  function outline() {
    const out = [];
    let fence = false;
    lines().forEach((l, i) => {
      if (/^\s{0,3}(```|~~~)/.test(l)) fence = !fence;
      const m = !fence && heading(l);
      if (m) out.push({ ...m, line: i });
    });
    return out;
  }

  function stats() {
    const text = area.value;
    const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;
    const before = text.slice(0, area.selectionStart);
    const line = before.split('\n').length;
    const col = before.length - before.lastIndexOf('\n');
    return { words, chars: text.length, line, col };
  }

  const emitStats = debounce(() => ev.emit('stats', stats()), 80);
  const emitOutline = debounce(() => ev.emit('outline', outline()), 250);
  const autosave = debounce(() => api.save(), Math.max(300, Number(ctx.settings.autosaveMs) || 1500));

  function showStrip(text, actions = []) {
    strip.replaceChildren(h('span', { text }), ...actions.map((a) => h('button', {
      class: 'nw-btn nw-btn--ghost nw-btn--sm', text: a.label, attrs: { type: 'button' }, on: { click: a.run },
    })));
    strip.hidden = false;
  }

  function load(content, sha, readOnly) {
    area.value = content;
    state.saved = content;
    state.sha = sha;
    state.readOnly = Boolean(readOnly);
    area.readOnly = state.readOnly;
    strip.hidden = true;
    if (state.readOnly) showStrip(t('This file is read only. Editing is off.'));
    renderReading();
    ev.emit('dirty', false);
    emitStats();
    emitOutline();
  }

  function renderReading() {
    if (state.mode === 'source') return;
    reading.textContent = area.value;
  }

  area.addEventListener('input', () => {
    ev.emit('change', area.value);
    ev.emit('dirty', dirty());
    emitStats();
    emitOutline();
    autosave();
  });
  area.addEventListener('keyup', emitStats);
  area.addEventListener('click', emitStats);
  area.addEventListener('blur', () => {
    if (dirty()) api.save();
  });

  const api = {
    get path() {
      return state.path;
    },
    get mode() {
      return state.mode;
    },
    async open(path, opts = {}) {
      if (state.path && dirty()) await api.save();
      state.path = path;
      try {
        const res = unwrap(await ctx.vault.read(path));
        load(res.content || '', res.sha256, res.readOnly);
      } catch (err) {
        load('', null, true);
        showStrip(t('The file could not be opened. {reason}', { reason: errorText(err) }));
      }
      if (opts.heading) api.scrollToHeading(opts.heading);
      else if (opts.line != null) api.scrollToHeading(Number(opts.line));
    },
    isDirty: dirty,
    async save() {
      autosave.cancel();
      if (!state.path || !dirty()) return true;
      if (state.saving) return state.saving;
      const content = area.value;
      state.saving = (async () => {
        const res = await ctx.vault.write(state.path, content, state.sha);
        if (res && res.ok === false) {
          if (res.code === 'conflict') {
            showStrip(t('The file has changed on disk.'), [
              { label: t('Load the version on disk'), run: () => load(res.current.content, res.current.sha256, false) },
              {
                label: t('Keep mine'),
                run: async () => {
                  state.sha = res.current.sha256;
                  strip.hidden = true;
                  await api.save();
                },
              },
            ]);
          } else {
            showStrip(t('The note could not be saved. {reason}', { reason: errorText(res) }));
          }
          return false;
        }
        state.sha = res.sha256;
        state.saved = content;
        ev.emit('dirty', dirty());
        return true;
      })().finally(() => {
        state.saving = null;
      });
      return state.saving;
    },
    setMode(mode) {
      state.mode = mode === 'reading' || mode === 'split' ? mode : 'source';
      root.dataset.mode = state.mode;
      area.hidden = state.mode === 'reading';
      reading.hidden = state.mode === 'source';
      renderReading();
    },
    focus() {
      (state.mode === 'reading' ? reading : area).focus();
    },
    getSelection() {
      return area.value.slice(area.selectionStart, area.selectionEnd);
    },
    replaceSelection(text) {
      if (state.readOnly) return;
      area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end');
      area.dispatchEvent(new Event('input'));
    },
    insertAtCursor(text) {
      if (state.readOnly) return;
      area.setRangeText(text, area.selectionStart, area.selectionStart, 'end');
      area.dispatchEvent(new Event('input'));
    },
    scrollToHeading(target) {
      const all = lines();
      // 0 based line, same as the editor
      let line = typeof target === 'number' ? target : -1;
      if (typeof target === 'string') {
        const wanted = target.toLowerCase();
        line = all.findIndex((l) => heading(l)?.text.toLowerCase() === wanted);
      }
      if (line < 0 || line >= all.length) return;
      const pos = all.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
      area.focus({ preventScroll: true });
      area.setSelectionRange(pos, pos + (all[line] || '').length);
      const lh = parseFloat(getComputedStyle(area).lineHeight) || 20;
      area.scrollTop = Math.max(0, (line - 3) * lh);
      emitStats();
    },
    stats,
    outline,
    onChange: (cb) => ev.on('change', cb),
    onDirty: (cb) => ev.on('dirty', cb),
    onStats: (cb) => ev.on('stats', cb),
    onOutline: (cb) => ev.on('outline', cb),
    async externalChange() {
      if (!state.path) return;
      let res;
      try {
        res = unwrap(await ctx.vault.read(state.path));
      } catch {
        return;
      }
      if (res.sha256 === state.sha) return;
      if (!dirty()) {
        const pos = area.selectionStart;
        load(res.content || '', res.sha256, res.readOnly);
        area.setSelectionRange(Math.min(pos, area.value.length), Math.min(pos, area.value.length));
      } else {
        showStrip(t('The file has changed on disk.'), [
          { label: t('Load the version on disk'), run: () => load(res.content, res.sha256, res.readOnly) },
          { label: t('Keep mine'), run: async () => { state.sha = res.sha256; strip.hidden = true; await api.save(); } },
        ]);
      }
    },
    rename(newPath) {
      state.path = newPath;
    },
    get readOnly() {
      return state.readOnly;
    },
    destroy() {
      autosave.cancel();
      emitStats.cancel();
      emitOutline.cancel();
      ev.clear();
      root.remove();
      return Promise.resolve(true);
    },
  };
  api.setMode('source');
  return api;
}
