// Tabbed editor area: tab strip (drag to reorder, middle click to close, unsaved mark),
// navigation history per tab (Alt+←/→), views created lazily.
import { t, n } from '../../i18n/index.js';
import { h } from '../../ui/dom.js';
import { icon } from './icons.js';
import { extname, IMAGE_EXT, noteName, basename, unwrap } from '../core/util.js';
import { modal } from './dialogs.js';

const NOTE_EXT = new Set(['md', 'markdown', 'txt', 'json', 'py', 'sh', 'js', 'mjs', 'css', 'html', 'yml', 'yaml', 'toml', 'csv', 'desktop', 'ini', 'cfg']);
const HISTORY_MAX = 50;
// Panels give 1 based lines, the editor view expects 0 based ones.
const toZero = (line) => (Number.isFinite(Number(line)) && Number(line) > 0 ? Number(line) - 1 : undefined);

export const kindOf = (path) => {
  const ext = extname(path);
  if (!ext || NOTE_EXT.has(ext)) return 'note';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ext === 'canvas') return 'canvas';
  return 'unsupported';
};

/**
 * @param {{ strip: HTMLElement, panes: HTMLElement, ws: object }} opts
 */
export function createTabs({ strip, panes, ws }) {
  /** @type {Array<any>} */
  const tabs = [];
  let active = null;
  let seq = 0;

  const emptyPane = h('div', { class: 'nw-empty-pane' }, [
    h('p', { class: 'nw-empty-pane__title', text: t('No note is open') }),
    h('div', { class: 'nw-empty-pane__actions' }, [
      [t('New note'), 'Ctrl+N', 'notes:new-note'],
      [t('Find note'), 'Ctrl+O', 'notes:quick-switcher'],
      [t('Daily note'), '', 'notes:daily-note'],
      [t('Command palette'), 'Ctrl+P', 'notes:command-palette'],
    ].map(([label, key, id]) => h('button', {
      class: 'nw-btn nw-btn--ghost',
      attrs: { type: 'button' },
      on: { click: () => ws.commands.run(id) },
    }, [h('span', { text: label }), key ? h('kbd', { text: key }) : null]))),
  ]);
  panes.append(emptyPane);

  function tabEl(tab) {
    const title = h('span', { class: 'nw-tab__title' });
    const dot = h('span', { class: 'nw-tab__dirty', attrs: { 'aria-hidden': 'true' } });
    const close = h('button', {
      class: 'nw-tab__close',
      attrs: { type: 'button', tabindex: '-1', 'aria-label': t('Close tab') },
      on: {
        click: (event) => {
          event.stopPropagation();
          api.close(tab);
        },
      },
    }, [icon('close', 1.6)]);
    const el = h('div', {
      class: 'nw-tab',
      attrs: { role: 'tab', tabindex: '-1', draggable: 'true', 'aria-selected': 'false', id: `nw-tab-${tab.id}`, 'aria-controls': `nw-pane-${tab.id}` },
      on: {
        click: () => api.activate(tab),
        auxclick: (event) => {
          if (event.button === 1) {
            event.preventDefault();
            api.close(tab);
          }
        },
        mousedown: (event) => {
          if (event.button === 1) event.preventDefault(); // no autoscroll
        },
      },
    }, [title, dot, close]);
    tab.el = el;
    tab.titleEl = title;
    return el;
  }

  function updateTabLabel(tab) {
    const name = tab.path ? (tab.kind === 'note' && /\.md$/i.test(tab.path) ? noteName(tab.path) : basename(tab.path)) : t('New tab');
    tab.titleEl.textContent = name;
    tab.el.title = tab.path || '';
    tab.el.classList.toggle('is-dirty', Boolean(tab.dirty));
    tab.el.setAttribute('aria-label', tab.dirty ? t('{name}, unsaved changes', { name }) : name);
  }

  // --- Reordering by drag ---------------------------------------------------
  let dragTab = null;
  strip.addEventListener('dragstart', (event) => {
    const el = event.target.closest?.('.nw-tab');
    dragTab = tabs.find((x) => x.el === el) || null;
    if (!dragTab) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragTab.path ? `[[${ws.index.linkTextFor(dragTab.path, '')}]]` : '');
    el.classList.add('is-dragging');
  });
  strip.addEventListener('dragover', (event) => {
    if (!dragTab) return;
    event.preventDefault();
    const over = event.target.closest?.('.nw-tab');
    if (!over || over === dragTab.el) return;
    const r = over.getBoundingClientRect();
    const after = event.clientX > r.left + r.width / 2;
    strip.insertBefore(dragTab.el, after ? over.nextSibling : over);
  });
  strip.addEventListener('drop', (event) => {
    if (dragTab) event.preventDefault();
  });
  strip.addEventListener('dragend', () => {
    if (!dragTab) return;
    dragTab.el.classList.remove('is-dragging');
    const order = [...strip.querySelectorAll('.nw-tab')];
    tabs.sort((a, b) => order.indexOf(a.el) - order.indexOf(b.el));
    dragTab = null;
    ws.persistTabs();
  });

  // Keyboard: ←/→ moves between tabs, Delete closes
  strip.addEventListener('keydown', (event) => {
    const i = tabs.findIndex((x) => x.el === document.activeElement);
    if (i === -1) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next = tabs[(i + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      api.activate(next);
      next.el.focus();
    } else if (event.key === 'Delete') {
      event.preventDefault();
      api.close(tabs[i]);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      api.activeView()?.focus();
    }
  });

  // --- Pane content -----------------------------------------------------------
  async function ensureView(tab) {
    if (tab.view) return tab.view;
    tab.pane.replaceChildren();
    const view = await ws.createView(tab.pane);
    tab.view = view;
    tab.unsubs = [
      view.onDirty?.((d) => {
        tab.dirty = Boolean(d);
        updateTabLabel(tab);
        if (tab === active) ws.onActiveStatus(tab);
      }),
      view.onStats?.((s) => {
        if (tab === active) ws.onActiveStats(s);
      }),
      view.onOutline?.((o) => {
        if (tab === active) ws.onActiveOutline(o);
      }),
      // "Close without saving" in the editor strip (already discarded) closes the tab without saving
      (view.onRequestClose || view.onClose)?.call(view, () => {
        tab.discarded = true;
        tab.dirty = false;
        api.close(tab, { save: false });
      }),
    ].filter((f) => typeof f === 'function');
    view.setMode?.(tab.mode || ws.settings.values.defaultMode || 'source');
    return view;
  }

  function dropView(tab) {
    if (!tab.view) return;
    tab.unsubs?.forEach((f) => f());
    tab.unsubs = [];
    const view = tab.view;
    tab.view = null;
    try {
      Promise.resolve(view.destroy()).then((res) => {
        if (res && res.ok === false) {
          const name = basename(tab.path || '');
          ws.toast(res.savedAs ? t('“{name}” could not be saved. Its text is kept in {copy}.', { name, copy: res.savedAs }) : t('“{name}” could not be saved.', { name }), 'error');
        }
      }).catch((err) => console.warn(err));
    } catch (err) {
      console.warn(err);
    }
  }

  async function renderNonNote(tab) {
    dropView(tab);
    const { path } = tab;
    if (tab.kind === 'image') {
      let src = '';
      try {
        src = await ws.vault.fileUrl(path);
      } catch {
        src = '';
      }
      tab.pane.replaceChildren(h('div', { class: 'nw-media' }, [
        typeof src === 'string' && src ? h('img', { attrs: { src, alt: basename(path) } }) : h('p', { class: 'nw-empty', text: t('The image could not be loaded.') }),
        h('p', { class: 'nw-media__cap', text: path }),
      ]));
    } else if (tab.kind === 'canvas') {
      try {
        const res = unwrap(await ws.vault.read(path));
        const data = JSON.parse(res.content || '{}');
        const nodes = Array.isArray(data.nodes) ? data.nodes : [];
        const files = nodes.filter((x) => x.type === 'file' && x.file).map((x) => x.file);
        const texts = nodes.filter((x) => x.type === 'text' && x.text).map((x) => x.text.split('\n')[0]);
        const cards = n(nodes.length, '{n} card', '{n} cards');
        const edges = n(Array.isArray(data.edges) ? data.edges.length : 0, '{n} connection', '{n} connections');
        tab.pane.replaceChildren(h('div', { class: 'nw-unsupported' }, [
          h('p', { class: 'nw-unsupported__title', text: t('{name} · read only preview', { name: basename(path) }) }),
          h('p', { class: 'nw-empty', text: t('{cards}, {connections}. Canvas files cannot be edited here.', { cards, connections: edges }) }),
          files.length ? h('ul', { class: 'nw-unsupported__list' }, files.slice(0, 80).map((f) => h('li', {}, [h('button', {
            class: 'nw-link-row', attrs: { type: 'button' }, on: { click: () => ws.openNote(f) },
          }, [h('span', { text: f })])]))) : null,
          texts.length ? h('ul', { class: 'nw-unsupported__list' }, texts.slice(0, 40).map((text) => h('li', { text }))) : null,
        ]));
      } catch {
        tab.pane.replaceChildren(h('div', { class: 'nw-unsupported' }, [h('p', { class: 'nw-empty', text: t('The canvas could not be read.') })]));
      }
    } else {
      tab.pane.replaceChildren(h('div', { class: 'nw-unsupported' }, [
        h('p', { class: 'nw-unsupported__title', text: basename(path) }),
        h('p', { class: 'nw-empty', text: t('This type of file cannot be opened here.') }),
        h('button', { class: 'nw-btn nw-btn--ghost', text: t('Show in file manager'), attrs: { type: 'button' }, on: { click: () => ws.showInFolder(path) } }),
      ]));
    }
  }

  const isDirtyTab = (tab) => Boolean(tab.view && (tab.dirty || tab.view.isDirty?.()));

  /**
   * Loads a path into a tab without touching its history. True on success.
   * When unsaved text cannot be saved, or the view keeps its document (open → false), the tab
   * stays as it is and false is returned: unsaved text is never dropped silently.
   * null: another note was opened in this tab in the meantime.
   */
  async function load(tab, path, opts = {}) {
    if (isDirtyTab(tab) && tab.path !== path) {
      let ok;
      try {
        ok = await tab.view.save();
      } catch {
        ok = false;
      }
      if (ok === false || isDirtyTab(tab)) return false;
    }
    tab.loadSeq = (tab.loadSeq || 0) + 1;
    const seq = tab.loadSeq;
    const kind = kindOf(path);
    if (kind === 'note') {
      const fresh = !tab.view;
      const view = await ensureView(tab);
      if (seq !== tab.loadSeq) return null; // the tab has moved on
      let res;
      try {
        res = await view.open(path, { line: toZero(opts.line), heading: opts.heading });
      } catch (err) {
        console.warn('Note could not be opened:', path, err);
        res = false;
      }
      if (res === null || seq !== tab.loadSeq) return null;
      if (res === false && !fresh && view.path !== path) return false; // the view kept its old document
      tab.path = path;
      tab.kind = kind;
      tab.dirty = Boolean(view.isDirty?.());
      updateTabLabel(tab);
      if (tab === active) {
        ws.onActiveChanged(tab);
        if (opts.focus !== false) view.focus();
      }
    } else {
      if (isDirtyTab(tab)) return false;
      tab.path = path;
      tab.kind = kind;
      tab.dirty = false;
      updateTabLabel(tab);
      await renderNonNote(tab);
      if (tab === active) ws.onActiveChanged(tab);
    }
    return true;
  }

  function pushHistory(tab, path) {
    tab.history = tab.history.slice(0, tab.hi + 1);
    if (tab.history[tab.history.length - 1] !== path) tab.history.push(path);
    if (tab.history.length > HISTORY_MAX) tab.history.shift();
    tab.hi = tab.history.length - 1;
  }

  /** What to do with a tab that cannot be saved: 'retry' | 'discard' | null (cancel). */
  async function askUnsaved(tab) {
    return modal({
      title: t('“{name}” could not be saved', { name: basename(tab.path || '') }),
      message: t('This tab has changes that could not be written to disk (a conflict, missing permission or a deleted file). If you close without saving, a copy of the text stays in file recovery.'),
      buttons: [
        { label: t('Cancel'), value: null },
        { label: t('Close without saving'), value: 'discard', kind: 'danger' },
        { label: t('Try saving again'), value: 'retry', kind: 'primary' },
      ],
    });
  }

  /** Tries to save the view and asks the user when that fails. True: the tab may go. */
  async function settle(tab) {
    for (;;) {
      if (!isDirtyTab(tab)) return true;
      let ok;
      try {
        ok = await tab.view.save();
      } catch {
        ok = false;
      }
      if (ok !== false && !isDirtyTab(tab)) return true;
      await api.activate(tab);
      const choice = await askUnsaved(tab);
      if (choice === 'retry') continue;
      if (choice === 'discard') {
        try {
          await tab.view.discard?.();
        } catch (err) {
          console.warn(err);
        }
        tab.discarded = true;
        tab.dirty = false;
        return true;
      }
      return false;
    }
  }

  function create(path) {
    seq += 1;
    const tab = { id: seq, path, kind: kindOf(path || ''), view: null, history: [], hi: -1, dirty: false, mode: null, unsubs: [] };
    tab.pane = h('div', { class: 'nw-pane', attrs: { role: 'tabpanel', id: `nw-pane-${tab.id}`, 'aria-labelledby': `nw-tab-${tab.id}`, hidden: true } });
    panes.append(tab.pane);
    strip.append(tabEl(tab));
    tabs.push(tab);
    updateTabLabel(tab);
    return tab;
  }

  function show(tab) {
    if (active === tab) return;
    if (active && active.view && active.dirty) active.view.save();
    for (const other of tabs) {
      const on = other === tab;
      other.pane.hidden = !on;
      other.el.classList.toggle('is-active', on);
      other.el.setAttribute('aria-selected', String(on));
      other.el.tabIndex = on ? 0 : -1;
    }
    active = tab;
    emptyPane.hidden = Boolean(tab);
    tab?.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  async function go(dir) {
    const tab = active;
    if (!tab) return false;
    const target = tab.hi + dir;
    if (target < 0 || target >= tab.history.length) return false;
    const ok = await load(tab, tab.history[target]);
    if (ok) tab.hi = target;
    else if (ok === false) ws.toast(t('“{name}” could not be saved, so the tab stayed here. Your changes are kept.', { name: basename(tab.path || '') }), 'warn');
    ws.onActiveChanged(tab);
    ws.persistTabs();
    return ok;
  }

  const api = {
    list: () => tabs,
    active: () => active,
    activeView: () => active?.view || null,
    activePath: () => active?.path || null,

    /**
     * Opens a path. Switches to the tab that already shows it, unless a new tab is asked for.
     */
    async open(path, opts = {}) {
      let tab = null;
      const existing = tabs.find((x) => x.path === path);
      if (existing && !opts.newTab) {
        show(existing);
        if (existing.kind === 'note' && (!existing.view || existing.view.unread)) await load(existing, path, opts);
        else if (opts.heading) existing.view?.scrollToHeading(opts.heading);
        else if (opts.line) existing.view?.scrollToHeading(toZero(opts.line));
        ws.onActiveChanged(existing);
        if (opts.focus !== false) existing.view?.focus();
        ws.persistTabs();
        return existing;
      }
      tab = opts.newTab || !active ? create(path) : active;
      show(tab);
      let ok = await load(tab, path, opts);
      if (ok === false && tab.path !== path) {
        // Text that could not be saved is kept: the target opens in a new tab.
        ws.toast(t('“{name}” could not be saved. Your changes are kept and the other note opened in a new tab.', { name: basename(tab.path || '') }), 'warn');
        tab = create(path);
        show(tab);
        ok = await load(tab, path, opts);
      }
      if (ok) pushHistory(tab, path);
      ws.persistTabs();
      return tab;
    },

    /** Recreates the tabs of the last session; only the active one is loaded. */
    restore(paths, activeIndex) {
      for (const p of paths) {
        const restored = create(p);
        restored.history = [p];
        restored.hi = 0;
      }
      const target = tabs[Math.min(Math.max(0, activeIndex || 0), tabs.length - 1)];
      if (target) {
        show(target);
        return load(target, target.path, { focus: false });
      }
      return Promise.resolve();
    },

    async activate(tab) {
      if (!tab || tab === active) return;
      show(tab);
      if (!tab.view && tab.kind === 'note') await load(tab, tab.path, {});
      else if (tab.kind !== 'note' && !tab.pane.firstChild) await renderNonNote(tab);
      ws.onActiveChanged(tab);
      ws.persistTabs();
    },

    async close(tab = active, { save = true } = {}) {
      if (!tab) return;
      if (save && !(await settle(tab))) return false;
      const i = tabs.indexOf(tab);
      if (i === -1) return;
      const focused = [document.body, null].includes(document.activeElement)
        || tab.pane.contains(document.activeElement) || tab.el.contains(document.activeElement);
      dropView(tab);
      tab.pane.remove();
      tab.el.remove();
      tabs.splice(i, 1);
      if (active === tab) {
        const next = tabs[i] || tabs[i - 1] || null;
        if (next) await api.activate(next);
        else {
          show(null);
          ws.onActiveChanged(null);
        }
        if (focused) (active?.view ?? active?.el ?? emptyPane.querySelector('button')).focus();
      }
      ws.persistTabs();
      return true;
    },

    async back() {
      return go(-1);
    },
    async forward() {
      return go(1);
    },
    canBack: () => Boolean(active && active.hi > 0),
    canForward: () => Boolean(active && active.hi < active.history.length - 1),

    cycle(dir) {
      if (tabs.length < 2 || !active) return;
      const i = tabs.indexOf(active);
      api.activate(tabs[(i + dir + tabs.length) % tabs.length]);
    },

    setMode(mode) {
      if (!active?.view) return;
      active.mode = mode;
      active.view.setMode(mode);
      ws.onActiveStatus(active);
    },

    /** A file or folder was renamed: updates tab paths and histories. */
    renamePath(from, to) {
      const map = (p) => (p === from ? to : p && p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
      for (const tab of tabs) {
        const next = map(tab.path);
        tab.history = tab.history.map(map);
        if (next !== tab.path) {
          tab.path = next;
          tab.view?.rename(next);
          updateTabLabel(tab);
        }
      }
      if (active) ws.onActiveChanged(active);
      ws.persistTabs();
    },

    /** Closes the tabs of a deleted path without saving. */
    async closePath(path) {
      for (const tab of [...tabs]) {
        if (tab.path === path || (tab.path && tab.path.startsWith(`${path}/`))) {
          try {
            await tab.view?.discard?.();
          } catch (err) {
            console.warn(err);
          }
          await api.close(tab, { save: false });
        }
      }
    },

    tabsFor: (path) => tabs.filter((x) => x.path === path),
    isDirty: isDirtyTab,
    /** The app or the workspace is closing: every unsaved tab is saved, or the user decides. */
    async settleAll() {
      for (const tab of [...tabs]) if (!(await settle(tab))) return false;
      return true;
    },

    async saveAll() {
      const results = await Promise.all(tabs.filter(isDirtyTab).map((x) => x.view.save()));
      return results.every((r) => r !== false) && !tabs.some(isDirtyTab);
    },
    anyDirty: () => tabs.some((x) => x.dirty),

    destroy() {
      for (const tab of tabs) dropView(tab);
      tabs.length = 0;
      active = null;
    },
  };
  return api;
}
