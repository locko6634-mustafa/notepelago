'use strict';
// Main process: one window, one open notes folder. Serves the interface over app://, connects the
// vault file layer to IPC and rebuilds the graph in a worker thread when notes change.
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, screen, session: electronSession, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { t, getLanguage, setLanguage } = require('../js/i18n/index.js');
const { normalizeRules } = require('../js/graph/rules.js');
const { createCloseGuard } = require('./close-guard');
const { expandHome, folderId, isDir, obsidianDefaults, obsidianVaults, overlaps } = require('./folders');
const { registerIpc } = require('./ipc');
const { createLayoutStore } = require('./layout-store');
const { ORIGIN, createHandler, isAppPage } = require('./protocol');
const { createSettings } = require('./settings');
const { createVault } = require('./vault');

const ROOT = path.resolve(__dirname, '..');
const APP_ID = 'notepelago';
const MAP_URL = `${ORIGIN}/index.html`;
const PERMISSIONS = ['fullscreen', 'clipboard-sanitized-write'];
const WELCOME_URL = `${ORIGIN}/welcome.html`;
const SELF_TEST = process.env.NOTEPELAGO_SELFTEST === '1';
const GRAPH_QUIET_MS = 2000;
const SCAN_LIMIT_MS = 5 * 60 * 1000;

app.setName(APP_ID);
app.setAppUserModelId('io.github.locko6634-mustafa.notepelago');
// A separate profile for development: its own settings, recovery copies and single instance lock.
if (process.env.NOTEPELAGO_USERDATA) app.setPath('userData', path.resolve(process.env.NOTEPELAGO_USERDATA));
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('class', APP_ID);
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
}
// The app never goes online, so Chromium's background services stay off.
app.commandLine.appendSwitch('disable-features', [
  'MediaRouter', 'DialMediaRouteProvider', 'GlobalMediaControls', 'HardwareMediaKeyHandling', 'Translate',
  'OptimizationHints', 'AutofillServerCommunication', 'CertificateTransparencyComponentUpdater',
  ...(SELF_TEST ? ['CalculateNativeWinOcclusion'] : []),       // the test window may be behind others
].join(','));
for (const name of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability', 'no-pings']) app.commandLine.appendSwitch(name);

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const log = (...a) => { if (SELF_TEST) console.log('[notepelago]', ...a); };
const inProfile = (...parts) => path.join(app.getPath('userData'), ...parts);

let win = null;
let settings = null;
let guard = null;
let current = null;                // the open folder: { root, vault, layout, graph }
let missing = '';                  // remembered folder that is no longer there

// ---------------------------------------------------------------- window state

function loadWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(inProfile('window.json'), 'utf8'));
    const out = { width: Math.max(900, Number(s.width) || 1280), height: Math.max(600, Number(s.height) || 800), maximized: Boolean(s.maximized) };
    if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
      const visible = screen.getAllDisplays().some(({ workArea: a }) => s.x + 100 > a.x && s.y + 50 > a.y && s.x < a.x + a.width - 100 && s.y < a.y + a.height - 50);
      if (visible) Object.assign(out, { x: s.x, y: s.y });
    }
    return out;
  } catch {
    return { width: 1280, height: 800 };
  }
}

function saveWindowState(w) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(inProfile('window.json'), JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() }));
  } catch (err) {
    console.warn('[notepelago] window state not saved:', err.message);
  }
}

// ---------------------------------------------------------------- graph

const workers = new Map();         // running scan → its worker
let building = null;
let buildAgain = false;
let quietTimer = null;
let deferred = false;

const windowActive = () => win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();

function runWorker({ root, graph }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const worker = new Worker(path.join(__dirname, 'graph-worker.js'), {
      workerData: { root, output: graph, rules: settings.get().mapRules, language: getLanguage() },
    });
    // A scan that hangs must not keep the app from opening another folder.
    const limit = setTimeout(() => {
      done({ ok: false, code: 'io', message: 'The scan took too long' });
      worker.terminate();
    }, SCAN_LIMIT_MS);
    workers.set(root, worker);
    let finished = false;
    const done = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(limit);
      if (workers.get(root) === worker) workers.delete(root);
      log(`graph ${Date.now() - started} ms:`, JSON.stringify(result));
      if (!result.ok) console.warn('[notepelago] the folder could not be scanned:', result.message);
      resolve(result);
    };
    worker.once('message', done);
    worker.once('error', (err) => done({ ok: false, code: 'io', message: err.message }));
    worker.once('exit', (code) => done({ ok: false, code: 'io', message: `exit ${code}` }));
  });
}

/** One scan at a time; a request during a scan runs one more afterwards. */
function buildGraph() {
  if (building) {
    buildAgain = true;
    return building;
  }
  const folder = current;
  if (!folder) return Promise.resolve({ ok: false, code: 'not-found', message: 'No folder is open' });
  building = (async () => {
    let result;
    do {
      buildAgain = false;
      result = await runWorker(folder);
    } while (buildAgain && current === folder);
    building = null;
    if (current !== folder) return { ok: false, cancelled: true };
    if (result.ok && win && !win.isDestroyed()) win.webContents.send('graph:updated');
    return result;
  })();
  return building;
}

/** Notes changed: scan after two quiet seconds, or when a hidden window is shown again. */
function scheduleGraph() {
  clearTimeout(quietTimer);
  quietTimer = null;
  if (!windowActive()) {
    deferred = true;
    return;
  }
  quietTimer = setTimeout(buildGraph, GRAPH_QUIET_MS);
}

function resumeDeferred() {
  if (!deferred || !windowActive()) return;
  deferred = false;
  scheduleGraph();
}

function hasGraph(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).version === 3;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the open folder

const graphFile = (root) => inProfile('graphs', `${folderId(root)}.json`);

function openFolder(root) {
  const vault = createVault({
    root,
    recoveryDir: inProfile('recovery', folderId(root)),
    readOnly: normalizeRules(settings.get().mapRules).readOnly,
    trash: (abs) => shell.trashItem(abs),
  });
  const { vaultPath } = settings.get();
  settings.useFolder(folderId(root), obsidianDefaults(root), folderId(typeof vaultPath === 'string' && vaultPath ? expandHome(vaultPath) : root));
  current?.vault.close();
  clearTimeout(quietTimer);
  current = { root, vault, layout: createLayoutStore(inProfile('layout.json'), root), graph: graphFile(root) };
  vault.onChange((ev) => {
    if (win && !win.isDestroyed()) win.webContents.send('vault:change', ev);
    scheduleGraph();
  });
  missing = '';
  log('folder:', root);
}

/** Loads a page; false when another load has taken its place. */
async function show(url) {
  try {
    await win.loadURL(url);
    return true;
  } catch (err) {
    if (err.code === 'ERR_ABORTED' || !win || win.isDestroyed()) return false;
    throw err;
  }
}

/** Opens the map: at once from the last graph, or after the first scan. */
async function showMap() {
  const folder = current;
  if (hasGraph(folder.graph)) {
    win.webContents.once('did-finish-load', () => buildGraph());
  } else {
    const result = await buildGraph();
    if (!result.ok) return result;
  }
  if (!win || win.isDestroyed()) return { ok: false, cancelled: true };
  if (!(await show(MAP_URL)) || current !== folder) return { ok: false, cancelled: true };
  folder.vault.watch().catch((err) => console.warn('[notepelago] changes are not being watched:', err.message));
  return { ok: true };
}

let switching = 0;
async function switchTo(root) {
  if (!isDir(root)) return { ok: false, code: 'not-found', message: 'Not a folder' };
  if (overlaps(app.getPath('userData'), root) && root !== samplesDir()) return { ok: false, code: 'invalid', message: 'This folder belongs to the app' };
  // The new folder is scanned first; until then the open page keeps working on its own folder.
  const mine = ++switching;
  const target = { root, graph: graphFile(root) };
  if (current?.root !== root && !hasGraph(target.graph)) {
    const result = await runWorker(target);
    if (mine !== switching) return { ok: false, cancelled: true };
    if (!result.ok) return result;
  }
  if (current && !(await guard.ask('reload'))) return { ok: false, cancelled: true };
  if (mine !== switching || !win || win.isDestroyed()) return { ok: false, cancelled: true };
  // Nothing the old page still sends may reach the new folder.
  if (!(await show('about:blank'))) return { ok: false, cancelled: true };
  const before = current?.root;
  try {
    openFolder(root);
    settings.set({ vaultPath: root });
  } catch (err) {
    console.warn('[notepelago] the folder could not be opened:', err.message);
  }
  if (before !== current?.root) await workers.get(before)?.terminate();
  await building;
  const shown = current ? await showMap() : { ok: false, code: 'io', message: 'The folder could not be opened' };
  if (!shown.ok && !shown.cancelled) await show(WELCOME_URL);
  return shown;
}

const samplesDir = () => inProfile('sample-notes');
const obsidianConfig = () => process.env.NOTEPELAGO_OBSIDIAN || path.join(app.getPath('appData'), 'obsidian', 'obsidian.json');

const folder = {
  get: () => ({
    ok: true,
    name: current ? path.basename(current.root) : '',
    path: current?.root ?? '',
    samples: current?.root === samplesDir(),
    missing,
    found: obsidianVaults(obsidianConfig()),
  }),
  async choose() {
    const r = await dialog.showOpenDialog(win, { title: t('Choose your notes folder'), properties: ['openDirectory', 'createDirectory'], defaultPath: current?.root ?? app.getPath('documents') });
    return r.canceled || !r.filePaths[0] ? { ok: false, cancelled: true } : switchTo(path.resolve(r.filePaths[0]));
  },
  open(index) {
    const found = obsidianVaults(obsidianConfig())[index];
    return found ? switchTo(found.path) : { ok: false, code: 'not-found', message: 'Unknown folder' };
  },
  async samples() {
    const dir = samplesDir();
    if (!isDir(dir) || !fs.readdirSync(dir).length) {
      const { writeSamples } = await import('../tools/sample-vault.mjs');
      await writeSamples(dir, getLanguage());
    }
    return switchTo(dir);
  },
};

function rememberedFolder() {
  const wanted = process.env.NOTEPELAGO_VAULT || settings.get().vaultPath;
  if (typeof wanted !== 'string' || !wanted) return '';
  const root = expandHome(wanted);
  if (isDir(root)) return root;
  missing = root;
  return '';
}

// ---------------------------------------------------------------- security

function allowedExternal(url) {
  try {
    return ['https:', 'http:', 'mailto:', 'obsidian:'].includes(new URL(String(url)).protocol);
  } catch {
    return false;
  }
}

function hardenContents(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (allowedExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isAppPage(url)) return;
    event.preventDefault();
    if (allowedExternal(url)) shell.openExternal(url);
  });
  contents.on('will-frame-navigate', (event) => { if (!event.isMainFrame) event.preventDefault(); });
  contents.on('will-redirect', (event, url) => { if (!isAppPage(url)) event.preventDefault(); });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('context-menu', (_event, params) => showTextMenu(contents, params));
}

/** Right click in text: spelling, cut, copy and paste. The page's own menus come first and stop this event. */
function showTextMenu(contents, { isEditable, selectionText, editFlags, misspelledWord, dictionarySuggestions }) {
  const items = [];
  if (isEditable && misspelledWord) {
    for (const word of dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    if (!dictionarySuggestions.length) items.push({ label: t('No suggestions'), enabled: false });
    items.push({ label: t('Add to dictionary'), click: () => contents.session.addWordToSpellCheckerDictionary(misspelledWord) }, { type: 'separator' });
  }
  if (isEditable) items.push({ role: 'cut', label: t('Cut'), enabled: editFlags.canCut });
  if (isEditable || selectionText.trim()) items.push({ role: 'copy', label: t('Copy'), enabled: editFlags.canCopy });
  if (isEditable) items.push({ role: 'paste', label: t('Paste'), enabled: editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll', label: t('Select all') });
  if (items.length && win) Menu.buildFromTemplate(items).popup({ window: win });
}

function applySpellcheck(values) {
  const ses = electronSession.defaultSession;
  ses.setSpellCheckerEnabled(values.spellcheck === true);
  if (values.spellcheck !== true || process.platform === 'darwin') return;
  try {
    ses.setSpellCheckerLanguages([getLanguage() === 'tr' ? 'tr' : 'en-US']);
  } catch (err) {
    console.warn('[notepelago] spell checker:', err.message);
  }
}

// ---------------------------------------------------------------- menu and window

async function reloadUi() {
  if (!win || win.isDestroyed()) return false;
  const ok = await guard.ask('reload');
  if (ok && win && !win.isDestroyed()) win.webContents.reloadIgnoringCache();
  return ok;
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: t('File'),
      submenu: [
        { label: t('Open another folder…'), click: () => folder.choose() },
        { type: 'separator' },
        // No Ctrl+W here: in the notes workspace it closes a tab.
        { label: t('Quit'), accelerator: 'CmdOrCtrl+Q', click: () => guard.quit() },
      ],
    },
    {
      label: t('Edit'),
      submenu: [
        { role: 'cut', label: t('Cut') },
        { role: 'copy', label: t('Copy') },
        { role: 'paste', label: t('Paste') },
        { role: 'selectAll', label: t('Select all') },
      ],
    },
    {
      label: t('View'),
      submenu: [
        { label: t('Scan the folder again'), accelerator: 'CmdOrCtrl+R', click: () => buildGraph() },
        { label: t('Reload the window'), accelerator: 'CmdOrCtrl+Shift+R', click: () => reloadUi() },
        { type: 'separator' },
        { role: 'zoomIn', label: t('Zoom in'), accelerator: 'CmdOrCtrl+=' },
        { role: 'zoomIn', label: t('Zoom in'), accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'zoomOut', label: t('Zoom out'), accelerator: 'CmdOrCtrl+-' },
        { role: 'resetZoom', label: t('Normal size'), accelerator: 'CmdOrCtrl+0' },
        { type: 'separator' },
        { label: t('Full screen'), accelerator: 'F11', click: () => win?.setFullScreen(!win.isFullScreen()) },
        { role: 'minimize', label: t('Minimise') },
        { role: 'toggleDevTools', label: t('Developer tools'), accelerator: 'CmdOrCtrl+Shift+I' },
      ],
    },
  ]));
}

function createWindow() {
  const { maximized, ...bounds } = loadWindowState();
  win = new BrowserWindow({
    ...bounds,
    title: 'Notepelago',
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#cfdedd',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    show: false,
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true,            // switched on and off by the setting
    },
  });
  if (maximized) win.maximize();
  win.on('page-title-updated', (e) => e.preventDefault());
  win.once('ready-to-show', () => (SELF_TEST ? win.showInactive() : win.show()));
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) win.show(); }, 3000);
  for (const event of ['show', 'restore', 'focus']) win.on(event, resumeDeferred);
  win.on('closed', () => { win = null; });
  guard.watch(win);
  win.webContents.on('render-process-gone', (_e, { reason }) => recoverPage(reason));
}

let lastCrash = 0;
/** The page has died. What was on disk is safe; text that could not be saved has a copy in file recovery. */
async function recoverPage(reason) {
  if (!win || win.isDestroyed() || reason === 'clean-exit') return;
  console.error('[notepelago] the page has stopped:', reason);
  const again = Date.now() - lastCrash < 60000;
  lastCrash = Date.now();
  if (!again) await showMap().then((r) => r.ok || r.cancelled || show(WELCOME_URL)).catch(() => {});
  if (!win || win.isDestroyed()) return;
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Notepelago',
    message: t('The window stopped working and was opened again.'),
    detail: t('Your saved notes are not affected. Text that could not be saved is in file recovery: open the command palette (Ctrl+P) and search for “recovery”.'),
    buttons: again ? [t('Open again'), t('Close the app')] : [t('OK')],
    noLink: true,
  });
  if (!again) return;
  if (r.response === 1) app.quit(); else await showMap();
}

function focusWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------------------------------------------------------------- start

app.on('second-instance', focusWindow);
app.on('web-contents-created', (_e, contents) => hardenContents(contents));
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => current?.vault.close());

app.whenReady().then(async () => {
  settings = createSettings(inProfile('settings.json'));
  setLanguage(settings.get().language);
  guard = createCloseGuard({ t, log, onClosing: saveWindowState });
  protocol.handle('app', createHandler({ root: ROOT, session: () => current, log }));
  registerIpc({
    ipcMain, settings, folder, shell, isAppPage, allowedExternal,
    session: () => current,
    rebuild: () => buildGraph(),
    reload: () => reloadUi(),
    onSettings: (values) => {
      if (setLanguage(values.language) !== menuLanguage) {
        menuLanguage = getLanguage();
        buildMenu();
      }
      applySpellcheck(values);
    },
  });
  let menuLanguage = getLanguage();
  buildMenu();
  // Nothing the page does may reach the network.
  electronSession.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, cb) => cb({ cancel: true }));
  electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(PERMISSIONS.includes(permission)));
  electronSession.defaultSession.setPermissionCheckHandler((_wc, permission) => PERMISSIONS.includes(permission));
  applySpellcheck(settings.get());

  createWindow();
  const root = rememberedFolder();
  if (root) openFolder(root);
  const shown = root ? await showMap() : { ok: false };
  if (!shown.ok && !shown.cancelled) await show(WELCOME_URL);
  if (SELF_TEST) require('./selftest').run({ win, root: current?.root, guard, reloadUi });
}).catch((err) => {
  console.error('[notepelago]', err);
  dialog.showErrorBox('Notepelago', String(err?.message || err));
  app.exit(1);
});
