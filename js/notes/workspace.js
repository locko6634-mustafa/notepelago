// Notes workspace: left sidebar, tabbed editor, right sidebar and status bar, plus file operations,
// commands and the context object (ctx) handed to the editor.
import { t, n, locale } from '../i18n/index.js';
import { h } from '../ui/dom.js';
import { icon } from './shell/icons.js';
import { getBridge } from './core/bridge.js';
import { createSettingsStore } from './core/settings.js';
import { createVaultIndex } from './core/vault-index.js';
import {
  basename, debounce, dirname, errorText, fold, fuzzyScore, isMd, joinPath, noteName, safeName, stripMd, unwrap,
} from './core/util.js';
import { setDialogHost, confirmDialog, promptDialog, modal, toast } from './shell/dialogs.js';
import { closeMenu } from './shell/menu.js';
import { createTabs } from './shell/tabs.js';
import { createStatusBar } from './shell/statusbar.js';
import { createFallbackView } from './shell/fallback-view.js';
import { createFileTree } from './panels/file-tree.js';
import { createSearchPanel } from './panels/search.js';
import { createTagsPanel } from './panels/tags.js';
import { createBookmarksPanel } from './panels/bookmarks.js';
import { createBacklinksPanel, createOutgoingPanel } from './panels/links.js';
import { createOutlinePanel } from './panels/outline.js';
import { createCommandRegistry, keyLabel, matches } from './commands/registry.js';
import { openPicker } from './commands/picker.js';
import { createNoteOps, noteSearch, templatesOf, validateNoteName } from './commands/note-ops.js';
import { openLost, openRecovery } from './commands/recovery.js';
import { openSettings } from './commands/settings-dialog.js';

const EDITOR_URL = './editor/index.js';
const MODES = ['source', 'reading', 'split'];
const LEFT_W = [180, 480, 260];
const RIGHT_W = [200, 520, 280];
const NARROW_RIGHT = '(max-width: 1100px)';
const NARROW_LEFT = '(max-width: 760px)';
const RECENT_MAX = 30;

let editorModule = null;
let editorWarned = false;

async function loadEditor() {
  if (editorModule !== null) return editorModule;
  try {
    const mod = await import(EDITOR_URL);
    editorModule = typeof mod.createNoteView === 'function' ? mod : false;
    if (!editorModule) throw new Error('createNoteView is missing');
  } catch (err) {
    editorModule = false;
    if (!editorWarned) {
      editorWarned = true;
      console.warn('The editor failed to load, using the plain text view:', err?.message || err);
    }
  }
  return editorModule;
}

/**
 * @param {HTMLElement} host
 * @param {{ onToggle?: Function, onShowOnMap?: Function, onLowPower?: Function, refreshGraph?: Function }} hooks
 */
export async function createWorkspace(host, hooks) {
  const root = h('section', { class: 'nw', attrs: { 'aria-label': t('Notes workspace'), tabindex: '-1' } });
  const loading = h('div', { class: 'nw-loading', attrs: { role: 'status' } }, [h('p', { text: t('Reading your notes…') })]);
  root.append(loading);
  host.append(root);
  setDialogHost(root);

  const bridge = await getBridge();
  const settings = await createSettingsStore(bridge);
  const index = createVaultIndex(bridge);
  const cleanups = [];
  let session = { ...(settings.values.workspace || {}) };

  const ws = {
    root,
    bridge,
    vault: bridge.vault,
    index,
    settings,
    get session() {
      return session;
    },
    hooks,
  };

  ws.saveSession = (patch) => {
    session = { ...session, ...patch };
    settings.set({ workspace: session }, { quiet: true });
  };
  ws.toast = (text, kind) => toast(text, { kind });
  ws.copyText = async (text, done) => {
    try {
      await navigator.clipboard.writeText(text);
      ws.toast(done || t('Copied.'));
    } catch {
      ws.toast(t('The clipboard is not available.'), 'warn');
    }
  };
  ws.showInFolder = async (path) => {
    try {
      unwrap(await bridge.vault.showInFolder(path));
      if (bridge.demo) ws.toast(t('There is no file manager in the browser.'), 'warn');
    } catch (err) {
      ws.toast(errorText(err), 'error');
    }
  };

  // --- Build the index ----------------------------------------------------------
  const t0 = performance.now();
  try {
    await index.build();
  } catch (err) {
    loading.replaceChildren(
      h('p', { text: t('Your notes folder could not be read. {reason}', { reason: errorText(err) }) }),
      h('button', { class: 'nw-btn nw-btn--ghost', text: t('Back to the map'), attrs: { type: 'button' }, on: { click: () => root.remove() } }),
    );
    throw err;
  }
  console.info(`[notes] index: ${index.stats.notes} notes, ${index.stats.files} items, ${index.stats.buildMs} ms (total ${Math.round(performance.now() - t0)} ms)`);

  // --- Commands and editor context ----------------------------------------------
  const commands = createCommandRegistry();
  ws.commands = commands;

  const ctx = {
    vault: bridge.vault,
    notes: () => index.noteList(),
    resolveLink: (target, fromPath) => index.resolveLink(target, fromPath),
    linkTextFor: (path, fromPath) => index.linkTextFor(path, fromPath),
    backlinks: (path) => index.backlinks(path),
    tags: () => index.tags(),
    openNote: (target, o) => ws.openNote(target, o),
    templates: () => templatesOf(ws),
    settings: settings.values,
    onSettings: (cb) => settings.onChange(cb),
    registerCommand: (cmd) => commands.register(cmd),
    isReadOnly: (path) => index.isReadOnly(path),
    fileUrl: (path) => bridge.vault.fileUrl(path),
    resolveFile: (target, fromPath) => {
      const p = index.resolveLink(target, fromPath);
      return p && !index.isDir(p) ? p : null;
    },
    searchTag: (tag) => {
      showPanel('left', 'tags', true);
      tagsPanel.focus(String(tag || '').replace(/^#/, ''));
    },
  };
  ws.ctx = ctx;

  ws.createView = async (pane) => {
    const mod = await loadEditor();
    if (mod) {
      try {
        return mod.createNoteView(pane, ctx);
      } catch (err) {
        console.warn('The editor view could not be created, using the plain text view:', err);
      }
    }
    return createFallbackView(pane, ctx);
  };

  // --- Layout -------------------------------------------------------------------
  const iconBtn = (name, label, onClick, extra = {}) => h('button', {
    class: 'nw-icon-btn',
    attrs: { type: 'button', 'aria-label': label, title: label, ...extra },
    on: { click: onClick },
  }, [icon(name)]);

  const mapBtn = h('button', {
    class: 'nw-map-btn',
    attrs: { type: 'button', title: t('Back to the map (Esc)') },
    on: { click: () => ws.close() },
  }, [icon('back', 1.6), h('span', { text: t('Map') })]);
  const backBtn = iconBtn('back', t('Back (Alt+←)'), () => ws.tabs.back());
  const fwdBtn = iconBtn('forward', t('Forward (Alt+→)'), () => ws.tabs.forward());
  const leftToggle = iconBtn('sidebarLeft', t('Left sidebar'), () => toggleSide('left'), { 'aria-pressed': 'true' });
  const rightToggle = iconBtn('sidebarRight', t('Right sidebar'), () => toggleSide('right'), { 'aria-pressed': 'true' });
  const crumb = h('p', { class: 'nw-crumb', attrs: { 'aria-live': 'polite' } });
  const top = h('header', { class: 'nw-top' }, [
    mapBtn,
    h('div', { class: 'nw-top__nav' }, [leftToggle, backBtn, fwdBtn]),
    crumb,
    h('div', { class: 'nw-top__tools' }, [
      iconBtn('search', t('Quick switcher (Ctrl+O)'), () => commands.run('notes:quick-switcher')),
      iconBtn('command', t('Command palette (Ctrl+P)'), () => commands.run('notes:command-palette')),
      iconBtn('settings', t('Settings'), () => commands.run('notes:settings')),
      rightToggle,
    ]),
  ]);

  const leftRail = h('div', { class: 'nw-rail', attrs: { role: 'tablist', 'aria-label': t('Left panels'), 'aria-orientation': 'horizontal' } });
  const leftBody = h('div', { class: 'nw-side__body' });
  const left = h('aside', { class: 'nw-side nw-side--left', attrs: { 'aria-label': t('Left sidebar') } }, [leftRail, leftBody]);
  const rightRail = h('div', { class: 'nw-rail', attrs: { role: 'tablist', 'aria-label': t('Right panels') } });
  const rightBody = h('div', { class: 'nw-side__body' });
  const showOnMapBtn = h('button', {
    class: 'nw-btn nw-btn--ghost nw-side__foot',
    attrs: { type: 'button' },
    on: { click: () => commands.run('notes:show-on-map') },
  }, [icon('map'), h('span', { text: t('Show on the map') })]);
  const right = h('aside', { class: 'nw-side nw-side--right', attrs: { 'aria-label': t('Right sidebar') } }, [rightRail, rightBody, showOnMapBtn]);

  const strip = h('div', { class: 'nw-tabs scroll-thin', attrs: { role: 'tablist', 'aria-label': t('Open notes') } });
  const panes = h('div', { class: 'nw-panes' });
  const main = h('main', { class: 'nw-main' }, [strip, panes]);
  const leftSep = h('div', { class: 'nw-sep', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': t('Width of the left sidebar'), tabindex: '0' } });
  const rightSep = h('div', { class: 'nw-sep', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': t('Width of the right sidebar'), tabindex: '0' } });
  const body = h('div', { class: 'nw-body' }, [left, leftSep, main, rightSep, right]);
  const status = createStatusBar(main, {
    onModeClick: () => commands.run('notes:cycle-mode'),
    onBacklinksClick: () => showPanel('right', 'backlinks', true),
  });
  loading.remove();
  root.append(top, body);

  // --- Panels ---------------------------------------------------------------------
  const sides = {
    left: { el: left, rail: leftRail, body: leftBody, panels: new Map(), current: null, open: session.leftOpen !== false, peek: false },
    right: { el: right, rail: rightRail, body: rightBody, panels: new Map(), current: null, open: session.rightOpen !== false, peek: false },
  };

  function addPanel(side, key, label, iconName, panel) {
    const s = sides[side];
    const btn = h('button', {
      class: 'nw-rail__btn',
      attrs: { type: 'button', role: 'tab', 'aria-selected': 'false', 'aria-label': label, title: label, tabindex: '-1' },
      on: { click: () => showPanel(side, key) },
    }, [icon(iconName)]);
    s.rail.append(btn);
    panel.el.hidden = true;
    s.panels.set(key, { btn, panel });
  }

  function showPanel(side, key, reveal = false) {
    const s = sides[side];
    if (!s.panels.has(key)) return;
    s.current = key;
    for (const [k, { btn, panel }] of s.panels) {
      const on = k === key;
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      panel.el.hidden = !on;
      panel.setVisible?.(on && isSideVisible(side));
    }
    if (reveal && !isSideVisible(side)) toggleSide(side);
    ws.saveSession({ [`${side}Panel`]: key });
  }

  for (const s of Object.values(sides)) {
    s.rail.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const btns = [...s.rail.querySelectorAll('.nw-rail__btn')];
      const i = btns.indexOf(document.activeElement);
      if (i === -1) return;
      event.preventDefault();
      const next = btns[(i + (event.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length];
      next.click();
      next.focus();
    });
  }

  const narrow = { left: matchMedia(NARROW_LEFT), right: matchMedia(NARROW_RIGHT) };
  const isSideVisible = (side) => (narrow[side].matches ? sides[side].peek : sides[side].open);

  function applySides() {
    for (const side of ['left', 'right']) {
      const s = sides[side];
      const vis = isSideVisible(side);
      root.classList.toggle(`no-${side}`, !vis);
      root.classList.toggle(`peek-${side}`, narrow[side].matches && s.peek);
      s.el.toggleAttribute('inert', !vis);
      (side === 'left' ? leftToggle : rightToggle).setAttribute('aria-pressed', String(vis));
      const cur = s.panels.get(s.current);
      cur?.panel.setVisible?.(vis);
    }
  }

  function toggleSide(side) {
    const s = sides[side];
    if (narrow[side].matches) {
      s.peek = !s.peek;
      if (s.peek) {
        const other = side === 'left' ? 'right' : 'left';
        if (narrow[other].matches) sides[other].peek = false;
      }
    } else {
      s.open = !s.open;
      ws.saveSession({ [`${side}Open`]: s.open });
    }
    applySides();
  }
  for (const side of ['left', 'right']) {
    const fn = () => {
      sides[side].peek = false;
      applySides();
    };
    narrow[side].addEventListener('change', fn);
    cleanups.push(() => narrow[side].removeEventListener('change', fn));
  }

  // On a phone the sidebars cover the editor: they close once a note is chosen or the editor is tapped.
  function closeOverlays() {
    if (!narrow.left.matches || !(sides.left.peek || sides.right.peek)) return;
    sides.left.peek = false;
    sides.right.peek = false;
    applySides();
  }
  main.addEventListener('pointerdown', closeOverlays);

  // Sidebar widths (drag, or arrow keys)
  const widths = {
    left: clampW(session.leftW ?? LEFT_W[2], LEFT_W),
    right: clampW(session.rightW ?? RIGHT_W[2], RIGHT_W),
  };
  function clampW(v, [min, max]) {
    return Math.round(Math.min(max, Math.max(min, Number(v) || min)));
  }
  function applyWidths() {
    root.style.setProperty('--nw-left-w', `${widths.left}px`);
    root.style.setProperty('--nw-right-w', `${widths.right}px`);
    leftSep.setAttribute('aria-valuenow', String(widths.left));
    rightSep.setAttribute('aria-valuenow', String(widths.right));
  }
  const saveWidths = debounce(() => ws.saveSession({ leftW: widths.left, rightW: widths.right }), 300);
  function wireSep(sep, side) {
    const range = side === 'left' ? LEFT_W : RIGHT_W;
    sep.setAttribute('aria-valuemin', String(range[0]));
    sep.setAttribute('aria-valuemax', String(range[1]));
    sep.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      sep.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startW = widths[side];
      root.classList.add('is-resizing');
      const move = (e) => {
        const dx = e.clientX - startX;
        widths[side] = clampW(side === 'left' ? startW + dx : startW - dx, range);
        applyWidths();
      };
      const up = () => {
        sep.removeEventListener('pointermove', move);
        sep.removeEventListener('pointerup', up);
        sep.removeEventListener('pointercancel', up);
        root.classList.remove('is-resizing');
        saveWidths();
      };
      sep.addEventListener('pointermove', move);
      sep.addEventListener('pointerup', up);
      sep.addEventListener('pointercancel', up);
    });
    sep.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const dir = event.key === 'ArrowRight' ? 1 : -1;
      widths[side] = clampW(widths[side] + (side === 'left' ? dir : -dir) * 16, range);
      applyWidths();
      saveWidths();
    });
    sep.addEventListener('dblclick', () => {
      widths[side] = range[2];
      applyWidths();
      saveWidths();
    });
  }
  wireSep(leftSep, 'left');
  wireSep(rightSep, 'right');
  applyWidths();

  // --- Tabs ----------------------------------------------------------------------
  const tabs = createTabs({ strip, panes, ws });
  ws.tabs = tabs;
  ws.activePath = () => tabs.activePath();

  const persistTabs = debounce(() => {
    const list = tabs.list();
    ws.saveSession({
      tabs: list.map((tab) => tab.path).filter(Boolean),
      active: Math.max(0, list.indexOf(tabs.active())),
    });
  }, 300);
  ws.persistTabs = persistTabs;

  ws.confirmDiscard = (path) => confirmDialog({
    title: t('Not saved'),
    message: t('“{name}” could not be saved. Close the tab and discard the changes?', { name: noteName(path) }),
    okText: t('Discard changes'),
    danger: true,
  });

  // --- Bookmarks ----------------------------------------------------------------
  const bookmarkListeners = new Set();
  ws.bookmarks = () => (Array.isArray(settings.values.bookmarks) ? settings.values.bookmarks : []);
  ws.isBookmarked = (path) => ws.bookmarks().includes(path);
  ws.onBookmarks = (cb) => {
    bookmarkListeners.add(cb);
    return () => bookmarkListeners.delete(cb);
  };
  const setBookmarks = (list) => {
    settings.set({ bookmarks: list }, { quiet: true });
    bookmarkListeners.forEach((fn) => fn());
  };
  ws.toggleBookmark = (path = tabs.activePath()) => {
    if (!path) return;
    const list = ws.bookmarks();
    if (list.includes(path)) {
      setBookmarks(list.filter((p) => p !== path));
      ws.toast(t('Bookmark removed: {name}', { name: noteName(path) }));
    } else {
      setBookmarks([...list, path]);
      ws.toast(t('Bookmark added: {name}', { name: noteName(path) }));
    }
  };
  function renameBookmarks(from, to) {
    const list = ws.bookmarks();
    const next = list.map((p) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p));
    if (next.some((p, i) => p !== list[i])) setBookmarks(next);
  }

  // --- Create the panels ----------------------------------------------------------
  const tree = createFileTree(leftBody, ws);
  const search = createSearchPanel(leftBody, ws);
  const tagsPanel = createTagsPanel(leftBody, ws);
  const bookmarksPanel = createBookmarksPanel(leftBody, ws);
  addPanel('left', 'files', t('Files'), 'files', tree);
  addPanel('left', 'search', t('Search (Ctrl+Shift+F)'), 'search', search);
  addPanel('left', 'tags', t('Tags'), 'tag', tagsPanel);
  addPanel('left', 'bookmarks', t('Bookmarks'), 'bookmark', bookmarksPanel);

  const backlinksPanel = createBacklinksPanel(rightBody, ws);
  const outgoingPanel = createOutgoingPanel(rightBody, ws);
  const outlinePanel = createOutlinePanel(rightBody, ws);
  addPanel('right', 'backlinks', t('Backlinks'), 'backlink', backlinksPanel);
  addPanel('right', 'outgoing', t('Outgoing links'), 'link', outgoingPanel);
  addPanel('right', 'outline', t('Outline'), 'outline', outlinePanel);

  showPanel('left', sides.left.panels.has(session.leftPanel) ? session.leftPanel : 'files');
  showPanel('right', sides.right.panels.has(session.rightPanel) ? session.rightPanel : 'backlinks');
  applySides();

  // --- Active tab -----------------------------------------------------------------
  function saveState(tab) {
    if (!tab || !tab.path) return null;
    if (tab.view?.readOnly || index.isReadOnly(tab.path)) return 'readonly';
    if (tab.kind !== 'note') return null;
    return tab.dirty ? 'dirty' : 'saved';
  }
  const updateBacklinkCount = debounce(() => {
    const p = tabs.activePath();
    status.setBacklinks(p && isMd(p) ? new Set(index.backlinks(p).map((b) => b.path)).size : null);
  }, 150);

  ws.onActiveChanged = (tab) => {
    const path = tab?.path || null;
    crumb.textContent = path ? stripMd(path).split('/').join(' / ') : '';
    crumb.title = path || '';
    tree.setActive(path);
    backlinksPanel.setPath(path && isMd(path) ? path : null);
    outgoingPanel.setPath(path && isMd(path) ? path : null);
    const view = tab?.view;
    outlinePanel.setItems(view?.outline?.() || []);
    if (!tab) status.clear();
    status.setStats(view?.stats?.() || null);
    status.setSave(saveState(tab));
    status.setMode(view ? view.mode || 'source' : null);
    updateBacklinkCount();
    backBtn.disabled = !tabs.canBack();
    fwdBtn.disabled = !tabs.canForward();
    showOnMapBtn.disabled = !(path && isMd(path));
    if (path) recordRecent(path);
  };
  ws.onActiveStatus = (tab) => {
    status.setSave(saveState(tab));
    status.setMode(tab?.view ? tab.view.mode || 'source' : null);
  };
  ws.onActiveStats = (s) => status.setStats(s);
  ws.onActiveOutline = (o) => outlinePanel.setItems(o);
  ws.scrollActiveTo = (line, text) => {
    const v = tabs.activeView();
    if (!v) return;
    v.scrollToHeading(Number.isFinite(line) ? line : text); // outline lines come from the view (0 based)
    v.focus();
    closeOverlays();
  };

  function recordRecent(path) {
    const recent = (session.recent || []).filter((p) => p !== path);
    recent.unshift(path);
    ws.saveSession({ recent: recent.slice(0, RECENT_MAX) });
  }

  // --- Opening notes --------------------------------------------------------------
  ws.openNote = async (target, o = {}) => {
    if (!target) return null;
    let name = String(target).trim().replace(/^\[\[|\]\]$/g, '');
    let heading = o.heading;
    let path = index.findPath(name);
    if (!path) {
      const hash = name.indexOf('#');
      if (hash !== -1) {
        heading = heading || name.slice(hash + 1);
        name = name.slice(0, hash);
      }
      const pipe = name.indexOf('|');
      if (pipe !== -1) name = name.slice(0, pipe);
      path = index.findPath(name) || index.findPath(`${name}.md`) || index.resolveLink(name, tabs.activePath() || '');
    }
    if (!path) {
      if (!o.createIfMissing) {
        ws.toast(t('Note not found: {name}', { name }), 'warn');
        return null;
      }
      path = await createFromLink(name);
      if (!path) return null;
    }
    if (index.isDir(path)) {
      showPanel('left', 'files', true);
      tree.reveal(path, { focus: true });
      return path;
    }
    await tabs.open(path, { newTab: Boolean(o.newTab), line: o.line, heading, focus: o.focus });
    closeOverlays();
    return path;
  };

  /** A link to a note that does not exist was followed on the map. */
  ws.offerNote = async (target) => {
    if (index.resolveLink(target, '')) return ws.openNote(target);
    const ok = await confirmDialog({
      title: t('This note does not exist yet'),
      message: t('“{name}” is linked, but there is no such note. Create it?', { name: target }),
      okText: t('Create'),
    });
    return ok ? ws.openNote(target, { createIfMissing: true, newTab: true }) : ws.close();
  };

  async function createFromLink(link) {
    const clean = stripMd(link.trim());
    const folder = settings.values.newNoteFolder || '';
    const path = clean.includes('/')
      ? `${clean.split('/').map(safeName).filter(Boolean).join('/')}.md`
      : joinPath(folder, `${safeName(clean)}.md`);
    if (!safeName(basename(path).replace(/\.md$/, ''))) {
      ws.toast(t('This note name is not valid.'), 'warn');
      return null;
    }
    if (index.isReadOnly(path)) {
      ws.toast(t('Notes cannot be created here: the folder is read only.'), 'warn');
      return null;
    }
    try {
      unwrap(await bridge.vault.create(path, ''));
    } catch (err) {
      if (err.code !== 'exists') {
        ws.toast(t('The note could not be created. {reason}', { reason: errorText(err) }), 'error');
        return null;
      }
    }
    await index.refresh(path);
    return index.findPath(path) || path;
  }

  /** Refreshes the open view of a file that the app itself has written. */
  ws.notifyWritten = (path) => {
    for (const tab of tabs.tabsFor(path)) tab.view?.externalChange({ type: 'change', path, own: false });
  };

  // --- File operations --------------------------------------------------------------
  const writableDir = (dir) => !index.isReadOnly(joinPath(dir, 'x.md'));

  ws.newNote = async (dir = '', name) => {
    let folder = dir || settings.values.newNoteFolder || '';
    if (!writableDir(folder)) folder = '';
    const value = name || await promptDialog({
      title: t('New note'),
      label: folder ? t('Folder: {name}', { name: folder }) : t('Folder: top level'),
      value: noteName(index.uniquePath(folder, t('Untitled'), 'md')),
      okText: t('Create'),
      validate: validateNoteName,
      selectStem: false,
    });
    if (!value) return null;
    const path = joinPath(folder, `${safeName(value)}.md`);
    if (index.findPath(path)) {
      ws.toast(t('A note with this name already exists. Opening it.'), 'warn');
      return ws.openNote(path);
    }
    try {
      unwrap(await bridge.vault.create(path, ''));
    } catch (err) {
      ws.toast(t('The note could not be created. {reason}', { reason: errorText(err) }), 'error');
      return null;
    }
    await index.refresh(path);
    tree.reveal(path);
    return ws.openNote(path, { newTab: true });
  };

  ws.newFolder = async (dir = '') => {
    const parent = writableDir(dir) ? dir : '';
    const value = await promptDialog({
      title: t('New folder'),
      label: parent ? t('Inside: {name}', { name: parent }) : t('Inside: top level'),
      value: basename(index.uniquePath(parent, t('Untitled folder'))),
      okText: t('Create'),
      validate: validateNoteName,
      selectStem: false,
    });
    if (!value) return null;
    const path = joinPath(parent, safeName(value));
    try {
      unwrap(await bridge.vault.mkdir(path));
    } catch (err) {
      ws.toast(t('The folder could not be created. {reason}', { reason: errorText(err) }), 'error');
      return null;
    }
    await index.refresh(path);
    showPanel('left', 'files', true);
    tree.reveal(path, { focus: true });
    return path;
  };

  /** Notes whose links a rename or move would affect. */
  function affectedLinkers(path) {
    const sources = new Set();
    if (index.isDir(path)) {
      const prefix = `${path}/`;
      for (const note of index.notes.values()) {
        if (!note.path.startsWith(prefix)) continue;
        for (const b of index.backlinks(note.path)) if (!b.path.startsWith(prefix)) sources.add(b.path);
      }
    } else if (isMd(path)) {
      for (const b of index.backlinks(path)) sources.add(b.path);
    }
    return sources;
  }

  const fileList = (paths, max = 8) => `${paths.slice(0, max).join(', ')}${paths.length > max ? ' …' : ''}`;

  /** @param {'rename'|'move'} kind */
  async function doRename(from, to, kind) {
    const isMove = kind === 'move';
    if (from === to) return true;
    if (index.isReadOnly(from) || index.isReadOnly(to) || (index.isDir(from) && !writableDir(from))) {
      ws.toast(t('Read only items cannot be changed.'), 'warn');
      return false;
    }
    const roInside = index.isDir(from) ? index.readOnlyInside(from) : [];
    if (roInside.length) {
      ws.toast(t('“{name}” contains read only items ({files}) and cannot be moved.', { name: basename(from), files: fileList(roInside, 2) }), 'warn');
      return false;
    }
    if (index.findPath(to) && from.toLowerCase() !== to.toLowerCase()) {
      ws.toast(t('There is already an item with this name: {path}', { path: to }), 'warn');
      return false;
    }
    if (!(await tabs.saveAll())) {
      ws.toast(t('There are unsaved changes. Resolve the conflict first.'), 'warn');
      return false;
    }
    // The file layer knows exactly which notes it would write to.
    const check = await bridge.vault.rename(from, to, { dryRun: true });
    const linkers = check?.ok ? check.linkedFiles.length : 0;
    let updateLinks = Boolean(check?.ok && check.skippedFiles.length);
    if (linkers) {
      const choice = await modal({
        title: isMove ? t('Move and update links') : t('Rename and update links'),
        message: n(linkers,
          '“{from}” becomes “{to}”. The links in {n} note are updated to match. The old version of a changed note is kept in file recovery.',
          '“{from}” becomes “{to}”. The links in {n} notes are updated to match. The old versions of changed notes are kept in file recovery.',
          { from: basename(from), to }),
        buttons: [
          { label: t('Cancel'), value: null },
          { label: t('Leave links as they are'), value: 'plain' },
          { label: n(linkers, 'Update {n} note', 'Update {n} notes'), value: 'update', kind: 'primary' },
        ],
      });
      if (!choice) return false;
      updateLinks = choice === 'update';
    }
    if (!(await tabs.saveAll())) {
      ws.toast(t('There are unsaved changes. Resolve the conflict first.'), 'warn');
      return false;
    }
    let res;
    try {
      res = unwrap(await bridge.vault.rename(from, to, { updateLinks }));
    } catch (err) {
      // Rejected by the check before the move: nothing has changed. Show what blocks it and sync the index anyway.
      const blocked = err.result?.blocked || [];
      await index.refresh('');
      if (blocked.length) {
        await modal({
          title: isMove ? t('The item was not moved') : t('The item was not renamed'),
          message: t('{reason} No file was changed. Blocked by: {files}', { reason: errorText(err), files: fileList(blocked) }),
          buttons: [{ label: t('OK'), value: true, kind: 'primary' }],
        });
      } else {
        const values = { reason: errorText(err) };
        ws.toast(isMove ? t('The item could not be moved. {reason}', values) : t('The item could not be renamed. {reason}', values), 'error');
      }
      return false;
    }
    const finalPath = res.path || to;
    tabs.renamePath(from, finalPath);
    renameBookmarks(from, finalPath);
    const recent = (session.recent || []).map((p) => (p === from ? finalPath : p.startsWith(`${from}/`) ? finalPath + p.slice(from.length) : p));
    ws.saveSession({ recent });
    for (const p of res.updatedFiles || []) ws.notifyWritten(p);
    await index.refresh('');
    tree.reveal(finalPath, { focus: document.activeElement?.closest?.('.ft') != null });
    const failed = Array.isArray(res.failedFiles) ? res.failedFiles : [];
    const skipped = Array.isArray(res.skippedFiles) ? res.skippedFiles : [];
    const updated = res.updatedFiles?.length || 0;
    const counts = [n(updated, 'Links updated in {n} note.', 'Links updated in {n} notes.')];
    if (skipped.length) counts.push(n(skipped.length, '{n} read only file was skipped.', '{n} read only files were skipped.'));
    if (failed.length) {
      // The move worked but some links could not be updated: still a success, with a list of what is left.
      const files = fileList(failed.map((f) => `${f.path} (${errorText({ code: f.code })})`));
      await modal({
        title: t('Some links could not be updated'),
        message: [t('“{name}” is in its new place.', { name: basename(finalPath) }), ...counts, t('These notes still have the old link: {files}', { files })].join(' '),
        buttons: [{ label: t('OK'), value: true, kind: 'primary' }],
      });
    } else if (updated || skipped.length) {
      ws.toast(counts.join(' '));
    }
    return true;
  }

  ws.renamePath = async (path, newName) => {
    const clean = safeName(newName.replace(/\.md$/i, '')) + (/\.md$/i.test(newName) ? '.md' : '');
    if (!clean || clean === '.md') {
      ws.toast(t('This name is not valid.'), 'warn');
      return false;
    }
    return doRename(path, joinPath(dirname(path), clean), 'rename');
  };

  ws.renamePrompt = async (path) => {
    if (!path) return;
    const md = isMd(path);
    const value = await promptDialog({
      title: t('Rename'),
      label: t('New name'),
      value: md ? noteName(path) : basename(path),
      okText: t('Rename'),
      validate: validateNoteName,
      selectStem: !md,
    });
    if (value) await ws.renamePath(path, md ? `${value}.md` : value);
  };

  ws.movePath = (from, dir) => {
    if (dir && !writableDir(dir)) {
      ws.toast(t('The target folder is read only.'), 'warn');
      return Promise.resolve(false);
    }
    return doRename(from, joinPath(dir, basename(from)), 'move');
  };

  ws.movePrompt = (path) => {
    if (!path) return;
    const dirs = [''];
    for (const e of index.entries.values()) {
      if (e.type === 'dir' && writableDir(e.path) && e.path !== path && !e.path.startsWith(`${path}/`)) dirs.push(e.path);
    }
    openPicker({
      host: root,
      label: t('Move'),
      placeholder: t('Move “{name}” to which folder?', { name: basename(path) }),
      search: (q) => {
        const fq = fold(q.trim());
        return dirs
          .filter((d) => d !== dirname(path))
          .map((d) => ({ d, s: fq ? fuzzyScore(fq, fold(d || t('top level'))) : -d.length }))
          .filter((x) => !fq || x.s >= 0)
          .sort((a, b) => b.s - a.s)
          .map(({ d }) => ({ title: d || t('/ (top level)'), value: d }));
      },
      onChoose: (dir) => ws.movePath(path, dir),
    });
  };

  ws.duplicatePath = async (path) => {
    try {
      const res = unwrap(await bridge.vault.duplicate(path));
      await index.refresh(res.path);
      tree.reveal(res.path);
      ws.toast(t('Duplicated: {name}', { name: basename(res.path) }));
      return res.path;
    } catch (err) {
      ws.toast(t('The note could not be duplicated. {reason}', { reason: errorText(err) }), 'error');
      return null;
    }
  };

  ws.trashPath = async (path) => {
    if (!path) return false;
    const isDir = index.isDir(path);
    if (index.isReadOnly(path) || (isDir && !writableDir(path))) {
      ws.toast(t('Read only items cannot be deleted.'), 'warn');
      return false;
    }
    if (isDir && index.readOnlyInside(path).length) {
      ws.toast(t('“{name}” contains read only items and cannot be deleted.', { name: basename(path) }), 'warn');
      return false;
    }
    const inside = isDir ? [...index.entries.keys()].filter((p) => p.startsWith(`${path}/`)).length : 0;
    const linkers = affectedLinkers(path).size;
    const name = basename(path);
    const message = [isDir
      ? n(inside, '“{name}” and the {n} item inside it move to the system trash, where you can restore them.', '“{name}” and the {n} items inside it move to the system trash, where you can restore them.', { name })
      : t('“{name}” moves to the system trash, where you can restore it.', { name })];
    if (linkers) message.push(n(linkers, '{n} note links here; its link will stop working.', '{n} notes link here; their links will stop working.'));
    const ok = await confirmDialog({
      title: isDir ? t('Delete folder') : t('Delete note'),
      message: message.join(' '),
      okText: t('Move to trash'),
      danger: true,
    });
    if (!ok) return false;
    try {
      unwrap(await bridge.vault.trash(path));
    } catch (err) {
      // Rejected: the tabs stay open and the index syncs with the disk.
      await index.refresh('');
      ws.toast(t('The item could not be deleted. {reason}', { reason: errorText(err) }), 'error');
      return false;
    }
    await tabs.closePath(path); // only after success; the tab of a deleted note closes without saving
    await index.refresh(path);
    ws.toast(t('Moved to trash: {name}', { name }));
    return true;
  };

  // --- Changes on disk --------------------------------------------------------------
  cleanups.push(index.events.on('change', async ({ removed, events }) => {
    for (const ev of events) {
      // our own save: only a second tab with the same note has to hear about it
      if (ev.own && !(ev.type === 'change' && tabs.tabsFor(ev.path).length > 1)) continue;
      if (ev.type === 'rename' && ev.from) {
        tabs.renamePath(ev.from, ev.path);
        renameBookmarks(ev.from, ev.path);
      } else if (ev.type === 'change' || ev.type === 'add') {
        for (const tab of tabs.tabsFor(ev.path)) tab.view?.externalChange(ev);
      }
    }
    for (const p of removed) {
      for (const tab of tabs.tabsFor(p)) {
        if (tab.dirty) ws.toast(t('“{name}” was deleted from disk, but its tab has unsaved changes.', { name: basename(p) }), 'warn');
        else await tabs.close(tab, { save: false });
      }
    }
    updateBacklinkCount();
  }));

  // Settings changes: low power mode and font size
  cleanups.push(settings.onChange((v) => {
    hooks.onLowPower?.(Boolean(v.lowPower));
    root.style.setProperty('--nw-font-size', `${Number(v.fontSize) || 15}px`);
  }));
  root.style.setProperty('--nw-font-size', `${Number(settings.values.fontSize) || 15}px`);

  // --- Commands ---------------------------------------------------------------------
  const noteOps = createNoteOps(ws);
  const activeNote = () => {
    const p = tabs.activePath();
    return p && isMd(p) ? p : null;
  };
  const needNote = (fn) => () => {
    const p = tabs.activePath();
    if (!p) return ws.toast(t('Open a note first.'), 'warn');
    return fn(p);
  };

  ws.quickSwitcher = (query = '') => openPicker({
    host: root,
    label: t('Quick switcher'),
    placeholder: t('Type the name of a note…'),
    query,
    allowCreate: true,
    footer: t('↑↓ move · Enter open · Ctrl+Enter new tab · Shift+Enter new note with this name · Esc close'),
    search: noteSearch(ws),
    onChoose: (path, mods) => {
      if (mods.create) {
        const name = mods.query;
        const existing = index.resolveLink(name, '');
        if (existing && noteName(existing).toLowerCase() === name.toLowerCase()) return ws.openNote(existing, { newTab: mods.newTab });
        return ws.openNote(name, { createIfMissing: true, newTab: mods.newTab });
      }
      return ws.openNote(path, { newTab: mods.newTab });
    },
    onClose: () => {
      if (!root.querySelector('dialog[open]')) tabs.activeView()?.focus();
    },
  });

  ws.commandPalette = () => openPicker({
    host: root,
    label: t('Command palette'),
    placeholder: t('Type a command…'),
    search: (q) => {
      const fq = fold(q.trim());
      return commands.list()
        .map((c) => ({ c, s: fq ? fuzzyScore(fq, fold(c.title)) : 0 }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => b.s - a.s || (fq ? 0 : a.c.title.localeCompare(b.c.title, locale())))
        .map(({ c }) => ({ title: c.title, hint: c.hint || keyLabel(c.keys), value: c.id }));
    },
    onChoose: (id) => commands.run(id),
  });

  const cycleMode = (dir) => {
    const v = tabs.activeView();
    if (!v) return;
    const i = MODES.indexOf(v.mode || 'source');
    tabs.setMode(MODES[(i + dir + MODES.length) % MODES.length]);
  };

  const builtin = [
    { id: 'notes:quick-switcher', title: t('Quick switcher: open a note'), keys: 'Ctrl+O', global: true, run: () => ws.quickSwitcher() },
    { id: 'notes:command-palette', title: t('Command palette'), keys: 'Ctrl+P', global: true, run: () => ws.commandPalette() },
    { id: 'notes:new-note', title: t('New note'), keys: 'Ctrl+N', global: true, run: () => ws.newNote(tree.selectedDir() || dirname(tabs.activePath() || '')) },
    { id: 'notes:new-folder', title: t('New folder'), run: () => ws.newFolder(tree.selectedDir()) },
    { id: 'notes:global-search', title: t('Search in notes'), keys: 'Ctrl+Shift+F', global: true, run: () => { showPanel('left', 'search', true); search.focus(tabs.activeView()?.getSelection?.() || ''); } },
    { id: 'notes:close-tab', title: t('Close tab'), keys: 'Ctrl+W', global: true, run: () => tabs.close() },
    { id: 'notes:toggle-mode', title: t('Change mode: source / reading'), keys: 'Ctrl+E', global: true, run: () => { const v = tabs.activeView(); if (v) tabs.setMode(v.mode === 'source' ? 'reading' : 'source'); } },
    { id: 'notes:cycle-mode', title: t('Change mode: source → reading → split'), run: () => cycleMode(1) },
    { id: 'notes:mode-split', title: t('Split mode'), run: () => tabs.setMode('split') },
    { id: 'notes:back', title: t('Go back'), keys: 'Alt+ArrowLeft', global: true, run: () => tabs.back() },
    { id: 'notes:forward', title: t('Go forward'), keys: 'Alt+ArrowRight', global: true, run: () => tabs.forward() },
    { id: 'notes:next-tab', title: t('Next tab'), keys: 'Ctrl+Tab', global: true, run: () => tabs.cycle(1) },
    { id: 'notes:prev-tab', title: t('Previous tab'), keys: 'Ctrl+Shift+Tab', global: true, run: () => tabs.cycle(-1) },
    { id: 'notes:save', title: t('Save'), keys: 'Ctrl+S', global: true, run: () => tabs.activeView()?.save() },
    { id: 'notes:daily-note', title: t('Open daily note'), run: () => noteOps.dailyNote() },
    { id: 'notes:insert-template', title: t('Insert template'), run: () => noteOps.insertTemplate() },
    { id: 'notes:extract-selection', title: t('Move selection to a new note'), run: () => noteOps.extractSelection() },
    { id: 'notes:merge-note', title: t('Merge into another note'), run: () => noteOps.mergeInto() },
    { id: 'notes:toggle-bookmark', title: t('Add or remove bookmark'), run: needNote((p) => ws.toggleBookmark(p)) },
    { id: 'notes:file-recovery', title: t('File recovery: version history'), run: needNote((p) => openRecovery(ws, p)) },
    { id: 'notes:lost-files', title: t('File recovery: deleted and lost notes'), run: () => openLost(ws) },
    { id: 'notes:settings', title: t('Settings'), keys: 'Ctrl+,', global: true, run: () => openSettings(ws) },
    { id: 'notes:rename', title: t('Rename this note'), run: needNote((p) => ws.renamePrompt(p)) },
    { id: 'notes:move', title: t('Move this note'), run: needNote((p) => ws.movePrompt(p)) },
    { id: 'notes:duplicate', title: t('Duplicate this note'), run: needNote((p) => ws.duplicatePath(p)) },
    { id: 'notes:trash', title: t('Delete this note (move to trash)'), run: needNote((p) => ws.trashPath(p)) },
    { id: 'notes:reveal', title: t('Show this note in the file tree'), run: needNote((p) => { showPanel('left', 'files', true); tree.reveal(p, { focus: true }); }) },
    { id: 'notes:copy-path', title: t('Copy the path of this note'), run: needNote((p) => ws.copyText(p, t('Path copied.'))) },
    { id: 'notes:show-in-folder', title: t('Show in file manager'), run: needNote((p) => ws.showInFolder(p)) },
    { id: 'notes:show-on-map', title: t('Show on the map'), run: () => { const p = activeNote(); if (!p) return; ws.close().then((ok) => { if (ok !== false) hooks.onShowOnMap?.(stripMd(p)); }); } },
    { id: 'notes:close-workspace', title: t('Back to the map'), run: () => ws.close() },
    { id: 'notes:toggle-left', title: t('Show or hide the left sidebar'), run: () => toggleSide('left') },
    { id: 'notes:toggle-right', title: t('Show or hide the right sidebar'), run: () => toggleSide('right') },
    { id: 'notes:show-files', title: t('Show files'), run: () => { showPanel('left', 'files', true); tree.focus(); } },
    { id: 'notes:show-tags', title: t('Show tags'), run: () => { showPanel('left', 'tags', true); tagsPanel.focus(); } },
    { id: 'notes:show-bookmarks', title: t('Show bookmarks'), run: () => { showPanel('left', 'bookmarks', true); bookmarksPanel.focus(); } },
    { id: 'notes:show-backlinks', title: t('Show backlinks'), run: () => showPanel('right', 'backlinks', true) },
    { id: 'notes:show-outgoing', title: t('Show outgoing links'), run: () => showPanel('right', 'outgoing', true) },
    { id: 'notes:show-outline', title: t('Show outline'), run: () => showPanel('right', 'outline', true) },
  ];
  for (const c of builtin) commands.register(c);
  const globalIds = new Set(builtin.filter((c) => c.global).map((c) => c.id));

  // Workspace shortcuts run before the editor (capture phase), editor commands while bubbling.
  const modalOpen = () => Boolean(root.querySelector('dialog[open]') || root.querySelector('.nw-menu'));
  const onKeyCapture = (event) => {
    if (!ws.isOpen?.() || modalOpen()) return;
    for (const id of globalIds) {
      const c = commands.get(id);
      if (c?.binding && matches(c.binding, event)) {
        event.preventDefault();
        event.stopPropagation();
        commands.run(id);
        return;
      }
    }
  };
  const onKeyBubble = (event) => {
    if (!ws.isOpen?.() || event.defaultPrevented || modalOpen()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      ws.close();
      return;
    }
    // Shortcuts registered by the editor, when CodeMirror did not handle them
    for (const c of commands.list()) {
      if (globalIds.has(c.id) || !c.binding) continue;
      if (matches(c.binding, event)) {
        event.preventDefault();
        commands.run(c.id);
        return;
      }
    }
  };
  // Bound to the document: shortcuts work even when focus falls back to the body after a tab closes.
  document.addEventListener('keydown', onKeyCapture, true);
  document.addEventListener('keydown', onKeyBubble);
  cleanups.push(() => {
    document.removeEventListener('keydown', onKeyCapture, true);
    document.removeEventListener('keydown', onKeyBubble);
  });

  // Before the window closes or reloads: save every unsaved tab. If one cannot be saved, cancel the
  // close (false) and ask. The main process waits 4 s at most.
  let closeFlow = null;
  async function beforeClose(reason) {
    if (closeFlow) return false; // waiting for the user's decision
    if (await tabs.saveAll()) {
      persistTabs.flush();
      await settings.flush();
      return true;
    }
    // A tab could not be saved. Because the main process does not wait long, cancel now and ask in a
    // dialog; once the user has decided, the close is started again from here.
    closeFlow = (async () => {
      if (!isOpen) await ws.open();
      const settled = await tabs.settleAll();
      if (!settled) return;
      persistTabs.flush();
      await settings.flush();
      if (reason === 'reload') location.reload();
      else window.close();
    })().finally(() => {
      closeFlow = null;
    });
    return false;
  }
  ws.beforeClose = beforeClose;
  const lifecycle = window.notepelago?.lifecycle;
  if (lifecycle && typeof lifecycle.onBeforeClose === 'function') {
    const off = lifecycle.onBeforeClose((reason) => beforeClose(reason));
    if (typeof off === 'function') cleanups.push(off);
  }

  // Without lifecycle support: save on a best effort basis
  const onBeforeUnload = () => {
    if (tabs.anyDirty()) tabs.saveAll();
    settings.flush();
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  cleanups.push(() => window.removeEventListener('beforeunload', onBeforeUnload));

  // --- Open and close ---------------------------------------------------------------
  let isOpen = false;
  ws.open = async (opts = {}) => {
    if (!isOpen) {
      isOpen = true;
      root.hidden = false;
      hooks.onToggle?.(true);
    }
    if (opts.path) await ws.openNote(opts.path, { newTab: !tabs.list().some((tab) => tab.path === opts.path) && tabs.list().length > 0 });
    if (opts.switcher) ws.quickSwitcher();
    else if (!opts.path) (tabs.activeView() || null)?.focus?.();
    if (!tabs.active() && !opts.switcher) {
      const first = strip.querySelector('.nw-tab') || mapBtn;
      first.focus();
    }
  };
  ws.close = async () => {
    if (!isOpen) return;
    closeMenu();
    if (!(await tabs.settleAll())) return false;
    settings.flush();
    isOpen = false;
    root.hidden = true;
    hooks.onToggle?.(false);
    return true;
  };
  ws.isOpen = () => isOpen;
  ws.destroy = () => {
    cleanups.forEach((f) => f());
    tabs.destroy();
    [tree, search, tagsPanel, bookmarksPanel, backlinksPanel, outgoingPanel, outlinePanel].forEach((p) => p.destroy());
    index.destroy();
    settings.destroy();
    root.remove();
  };

  // Restore the last session
  const restorePaths = (session.tabs || []).filter((p) => index.exists(p));
  if (restorePaths.length) await tabs.restore(restorePaths, session.active || 0);
  else ws.onActiveChanged(null);

  return ws;
}

