// Entry of the map: loads the graph, builds the scene and the interface and connects them.
// The notes workspace (js/notes/**) loads when it is first opened.
import { getLanguage, t } from '../i18n/index.js';
import { getBridge } from '../notes/core/bridge.js';
import { createModel } from './model.js';
import { appendTask, decodeContent, encodeContent } from '../notes/editor/text.js';
import { unwrap } from '../notes/core/util.js';
import { changeLanguage, loadLayout, notesFolder, readSettings, saveLayout, writeSettings } from './store.js';
import { createBar } from './ui/bar.js';
import { createHelp } from './ui/help.js';
import { createLog } from './ui/log.js';
import { createNewNote } from './ui/new-note.js';
import { createNewTask } from './ui/new-task.js';
import { createNotePanel } from './ui/note.js';
import { h } from './ui/parts.js';
import { createSettings } from './ui/settings.js';
import { createTasks } from './ui/tasks.js';
import { createTopicList, createTopicsDialog } from './ui/topics.js';

const DATA_URL = 'data/graph.json';
const NARROW = matchMedia('(max-width: 760px)');
const NOTE_FADE = 70;          // transparent edge of the reading panel, the map shows through
const SAY_MS = 6000;
const MAP_LABEL = t('Map of your notes. Topics are islands, notes are houses. Arrow keys turn the map, with Shift they move it, plus and minus zoom. The Topics button lists the same notes.');

const sceneEl = document.getElementById('scene');
const uiEl = document.getElementById('ui');

let model = null;
let ui = null;                 // { bar, tasks, note, topics, log, newNote, settings, help }
let scene = null;
let sceneAsked = false;
let topicsKnown = false;       // a layout made from a graph without topics is not saved
let fallback = null;           // list of topics shown instead of the map when the scene fails
let away = false;              // the view has left all islands
let islandKey = null;
let opener = null;             // element that gets focus back when the reading panel closes
let workspace = null;
let workspaceOpen = false;
let workspaceOpener = null;

// ---------------------------------------------------------------- short messages and cover

const said = h('p', { class: 'say', attrs: { role: 'status' } });
let sayTimer = 0;
function say(text) {
  clearTimeout(sayTimer);
  said.textContent = text;
  sayTimer = setTimeout(() => { said.textContent = ''; }, SAY_MS);
}

const cover = h('section', { class: 'cover', attrs: { hidden: true } });
function showCover({ title, text, buttons = [], alert = false }) {
  cover.replaceChildren(
    h(alert ? 'h1' : 'p', { class: alert ? 'cover__title' : 'cover__wait', text: title }),
    ...(text ? [h('p', { text })] : []),
    ...(buttons.length ? [h('div', { class: 'cover__acts' }, buttons.map(([label, onClick], i) => h('button', {
      class: i ? 'btn btn--plain' : 'btn', text: label, attrs: { type: 'button' }, on: { click: onClick },
    })))] : []),
  );
  cover.dataset.kind = '';
  cover.setAttribute('role', alert ? 'alert' : 'status');
  cover.hidden = false;
}
const hideCover = () => { cover.hidden = true; };

const canFocus = (el) => Boolean(el?.isConnected && el !== document.body && el.checkVisibility({ visibilityProperty: true }));
function giveFocus(el) {
  const target = canFocus(el) ? el : ui?.bar.el.querySelector('.bar__btn--topics');
  target?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- space

/** Tells the scene which parts of the window the interface covers. */
function syncSpace() {
  if (!ui || !scene) return;
  const { bar, tasks, note } = ui;
  const insets = { left: 0, right: 0, bottom: 0 };
  if (note.isOpen() && NARROW.matches) insets.bottom = note.el.offsetHeight - NOTE_FADE / 2;
  else if (note.isOpen()) insets.right = note.el.offsetWidth - NOTE_FADE;
  else if (NARROW.matches && tasks.el.offsetHeight) insets.bottom = tasks.el.offsetHeight;
  scene.setInsets(insets);
  scene.setObstacles([bar.el, bar.drop, tasks.el]);
}

function syncChrome() {
  const reading = ui.note.isOpen();
  uiEl.classList.toggle('is-reading', reading);
  ui.tasks.setHidden(reading);
  ui.bar.setAway(Boolean(scene) && (away || reading));
  syncSpace();
}

// ---------------------------------------------------------------- navigation

function openNote(id) {
  const note = model.noteById.get(id);
  if (!note) return false;
  if (!ui.note.isOpen()) opener = document.activeElement;
  ui.bar.collapse();
  ui.note.open(note);
  syncChrome();
  scene?.focusNote(id);
  return true;
}

function closeNote({ stay = true } = {}) {
  const note = ui.note.current();
  if (!note) return;
  ui.note.close();
  syncChrome();
  giveFocus(opener);
  opener = null;
  if (stay) scene?.focusIsland(note.topic);
}

function openIsland(key) {
  closeNote({ stay: false });
  if (scene) scene.focusIsland(key);
  else ui.topics.open(key);
}

function showAll() {
  closeNote({ stay: false });
  scene?.focusAll();
}

function onView({ level, key }) {
  away = level !== 'all';
  if (level === 'island') islandKey = key;
  else if (level === 'all') islandKey = null;
  ui.bar.setAway(away || ui.note.isOpen());
}

// ---------------------------------------------------------------- notes workspace

function onWorkspaceToggle(open) {
  workspaceOpen = open;
  uiEl.toggleAttribute('inert', open);
  sceneEl.toggleAttribute('inert', open);
  scene?.setActive(!open);
  if (open) return;
  ui?.note.reload();
  if (ui) giveFocus(workspaceOpener);
  workspaceOpener = null;
}

/**
 * created: the workspace index may not know the new file yet, so it is refreshed first.
 * missing: target of a link to a note that does not exist; the user is asked whether to create it.
 */
async function openNotes({ path, switcher, palette = false, missing = '', created = false } = {}) {
  ui?.bar.collapse();
  workspaceOpener = document.activeElement;
  try {
    const mod = await import('../notes/index.js');
    workspace = await mod.openWorkspace({
      ...(created ? {} : { path, switcher }),
      onToggle: onWorkspaceToggle,
      onShowOnMap: showFromWorkspace,
      onLowPower: (on) => scene?.setLowPower(Boolean(on)),
      refreshGraph,
    });
    if (created) {
      await workspace.index.refresh(path);
      await workspace.openNote(path, { newTab: true });
    }
    if (missing) await workspace.offerNote(missing);
    if (palette) workspace.commandPalette();
  } catch (err) {
    console.error('Could not open the notes workspace:', err);
    say(t('The notes workspace could not be opened. Try restarting the app.'));
  }
}

/**
 * Changes a note without opening the editor. The file must still hold `expected`, and the write is checked again
 * against the version that was read. Returns the new content.
 */
async function changeFile(path, change, expected) {
  const { vault } = await getBridge();
  const now = unwrap(await vault.read(path));
  if (now.readOnly) throw Object.assign(new Error('Read only'), { code: 'read-only' });
  if (expected !== undefined && now.content !== expected) throw Object.assign(new Error('Changed on disk'), { code: 'conflict' });
  const { text, format } = decodeContent(now.content);
  const content = encodeContent(change(text), format);
  if (content === now.content) return content;
  unwrap(await vault.write(path, content, now.sha256));
  workspace?.notifyWritten(path);
  return content;
}

function showFromWorkspace(id) {
  if (!model || openNote(id)) return;
  const isRecord = model.records.some((r) => r.id === id);
  say(isRecord
    ? t('This is a record. It has no house on the map; you can find it in the harbour log.')
    : t('This note is not on the map yet. It will appear shortly.'));
}

// ---------------------------------------------------------------- settings

const APPLY = {
  lowPower: (on) => scene?.setLowPower(on),
  background: (on) => scene?.setBackground(on),
  paused: (on) => scene?.setPaused(on),
};

async function changeSetting(key, on) {
  APPLY[key](on);
  await writeSettings({ [key]: on });
  // the workspace keeps its own copy of the settings and must not write the old value back
  if (key === 'lowPower') workspace?.settings.set({ lowPower: on }, { quiet: true });
}

async function applySettings() {
  const values = await readSettings().catch((err) => {
    console.warn('Could not read the settings:', err);
    return {};
  });
  for (const [key, apply] of Object.entries(APPLY)) if (values[key] === true) apply(true);
}

// ---------------------------------------------------------------- setup

function buildUi() {
  const preview = (id) => scene?.preview(id);
  const onLayoutChange = () => syncSpace();
  const openPath = (path) => openNotes({ path });
  const vault = async () => (await getBridge()).vault;
  const topicsHere = () => ui.note.current()?.topic ?? islandKey;

  const settings = createSettings(uiEl, {
    read: readSettings, change: changeSetting, setLanguage: (value) => changeLanguage(value, getLanguage()), folder: notesFolder(),
  });
  const log = createLog(uiEl, model, { openPath });
  const topics = createTopicsDialog(uiEl, model, { openNote, openIsland, preview });
  const newNote = createNewNote(uiEl, model, {
    create: async (path, content) => (await vault()).create(path, content),
    defaultFolder: async () => String((await (await getBridge()).settings.get())?.newNoteFolder ?? ''),
    onCreated: (path) => openNotes({ path, created: true }),
  });
  const newTask = createNewTask(uiEl, {
    add: async (target, title, day) => {
      await changeFile(target.path, (text) => appendTask(text, title, day));
      ui.note.reload();
      say(t('Added to “{name}”. The boat appears in a moment.', { name: target.title }));
    },
  });
  const help = createHelp(uiEl);
  const bar = createBar(uiEl, model, {
    openNote,
    findText: async (query) => unwrap(await (await vault()).find(query)),
    openLog: (query) => log.open(query),
    newNote: () => newNote.open(topicsHere()),
    openTopics: () => topics.open(),
    openSettings: () => settings.open(),
    openHelp: () => help.open(),
    showAll,
    preview,
    setResults: (ids) => scene?.setResults(ids),
    onLayoutChange,
  });
  const tasks = createTasks(uiEl, model, { openNote, preview, onLayoutChange });
  const note = createNotePanel(uiEl, model, {
    readFile: async (path) => (await vault()).read(path),
    changeFile,
    fileUrl: async (path) => (await vault()).fileUrl(path),
    openNote,
    openIsland,
    openPath,
    openMissing: (target) => openNotes({ missing: target }),
    addTask: (target) => newTask.open(target),
    searchFor: (text) => bar.searchFor(text),
    close: () => closeNote(),
    preview,
  });
  // tab order: bar, tasks, reading panel, then the map (index.html)
  uiEl.prepend(bar.el, tasks.el, note.el);
  ui = { bar, tasks, note, topics, log, newNote, settings, help };
}

function updateUi() {
  const { bar, tasks, note, topics, log, newNote } = ui;
  for (const part of [topics, log, newNote, tasks, bar]) part.update(model);
  fallback?.update(model);
  if (!note.update(model)) {
    closeNote({ stay: false });
    say(t('The open note has been deleted.'));
  }
}

function sceneFailed(message) {
  console.warn('Could not draw the map:', message);
  try {
    scene?.dispose();
  } catch (err) {
    console.warn('Could not close the scene:', err);
  }
  scene = null;
  away = false;
  hideCover();
  if (fallback) return;
  fallback = createTopicList(model, { openNote, preview() {} });
  sceneEl.append(h('section', { class: 'plain-map', attrs: { 'aria-labelledby': 'plain-map-title' } }, [
    h('h1', { text: t('Topics'), attrs: { id: 'plain-map-title' } }),
    h('p', { text: t('The map could not be drawn on this device. Your notes are listed here, and you can still search, read and edit them.') }),
    fallback.el,
  ]));
  uiEl.classList.add('has-plain-map');
  syncChrome();
}

/** If a note was opened while the islands were being built, the map goes to it. */
function showScene() {
  if (model.notes.length) hideCover();
  const open = ui.note.current();
  if (open) scene?.focusNote(open.id);
}

async function buildScene() {
  sceneAsked = true;
  showCover({ title: t('Building the islands') });
  let canSave = topicsKnown;
  try {
    const [{ createScene }, layout] = await Promise.all([
      import('./scene.js'),
      loadLayout().catch((err) => {
        // an unreadable file may still be sound: do not overwrite it in this session
        canSave = false;
        console.warn('Could not read the layout, it will not be saved in this session:', err);
        return null;
      }),
    ]);
    scene = createScene(sceneEl, {
      onNote: openNote,
      onIsland: openIsland,
      onHome: showAll,
      onView,
      onLayout: (next) => {
        if (canSave) saveLayout(next).catch((err) => console.warn('Could not save the layout:', err));
      },
      onReady: showScene,
      onError: sceneFailed,
    });
    const canvas = sceneEl.querySelector('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', MAP_LABEL);
    canvas.tabIndex = 0;
    scene.setActive(!workspaceOpen);
    syncChrome();
    await applySettings();
    scene?.setData(model, layout);
  } catch (err) {
    sceneFailed(err?.message || String(err));
  }
}

function showEmpty() {
  const folder = notesFolder();
  showCover({
    title: t('No notes yet'),
    text: t('There is no .md file in this folder. Write your first note and the first island appears here. Every folder with notes becomes an island.'),
    alert: true,
    buttons: [[t('New note'), () => ui.newNote.open()], folder
      ? [t('Choose another folder'), () => folder.choose().then((r) => { if (!r?.ok && !r?.cancelled) say(t('The folder could not be changed.')); })]
      : [t('Open the notes workspace'), () => openNotes()]],
  });
  cover.dataset.kind = 'empty';
}

// ---------------------------------------------------------------- data

async function fetchGraph() {
  const read = window.notepelago.graph.read ?? (async () => {
    const res = await fetch(DATA_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  });
  const data = await read();
  if (!data || !Array.isArray(data.pages)) throw new Error('Unexpected data format');
  topicsKnown = Array.isArray(data.topics);
  return data;
}

async function retry() {
  showCover({ title: t('Reading your notes') });
  await window.notepelago?.rebuild?.()?.catch?.((err) => console.warn('Could not rebuild the graph:', err));
  await refreshGraph();
}

async function load() {
  try {
    model = createModel(await fetchGraph());
  } catch (err) {
    console.warn('Could not load graph.json:', err);
    if (model) return;           // the current map stays on screen
    showCover({
      title: t('The map could not be read'),
      text: t('The map data is missing or damaged ({reason}). Your notes are not affected.', { reason: err.message }),
      alert: true,
      buttons: [[t('Try again'), retry], [t('Open the notes workspace'), () => openNotes()]],
    });
    return;
  }
  if (ui) updateUi();
  else buildUi();
  if (sceneAsked) {
    scene?.setData(model);
    if (!model.notes.length) showEmpty();
    else if (cover.dataset.kind === 'empty') hideCover();
  } else if (model.notes.length) await buildScene();
  else {
    showEmpty();
    syncChrome();
  }
}

let loading = null;
let again = false;
/** A request that comes in during a refresh is not lost: the graph is read once more at the end. */
function refreshGraph() {
  if (loading) {
    again = true;
    return loading;
  }
  loading = (async () => {
    do {
      again = false;
      await load();
    } while (again);
  })().finally(() => { loading = null; });
  return loading;
}

// ---------------------------------------------------------------- keyboard

/** Ctrl and a letter, on the map. The workspace has its own list of commands. */
const COMMANDS = {
  o: () => openNotes({ switcher: true }),
  p: () => openNotes({ palette: true }),
  n: () => ui.newNote.open(ui.note.current()?.topic ?? islandKey),
  f: () => ui.bar.focus(),
  e: () => { if (ui.note.isOpen()) openNotes({ path: ui.note.current().path }); },
};

const isTyping = (el) => el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));

// Capture phase: the preview popover of the reading view closes itself on Esc and has to be noticed first.
window.addEventListener('keydown', (event) => {
  if (workspaceOpen || event.isComposing) return;
  const command = event.ctrlKey || event.metaKey;
  const run = command && !event.altKey && !event.shiftKey && Object.hasOwn(COMMANDS, event.key.toLowerCase()) && COMMANDS[event.key.toLowerCase()];
  if (run && ui) {
    event.preventDefault();
    document.querySelector('dialog[open]')?.close();
    run();
    return;
  }
  if (event.key === 'F1' && ui) {
    event.preventDefault();
    document.querySelector('dialog[open]')?.close();
    ui.help.open();
    return;
  }
  if (!ui || document.querySelector('dialog[open]')) return;     // the native dialog handles Esc itself
  if (event.key === '/' && !command && !isTyping(event.target)) {
    event.preventDefault();
    ui.bar.focus();
    return;
  }
  if (event.key !== 'Escape' || document.querySelector('.md-popover')) return;
  if (ui.bar.isOpen()) ui.bar.clear();
  else if (ui.note.isOpen()) closeNote();
  else if (away) scene?.focusAll();
  else return;
  event.preventDefault();
}, true);

window.addEventListener('resize', syncSpace);

// ---------------------------------------------------------------- start

document.body.classList.add('map-app');
sceneEl.append(cover);
uiEl.append(said);
getBridge()
  .then((bridge) => bridge.graph.onUpdated(() => refreshGraph()))
  .catch((err) => console.warn('Cannot listen for graph updates:', err));
refreshGraph();
