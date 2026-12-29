'use strict';
// Renderer → main calls. Only the app's own top level page may call; files served from the notes folder may not.

const VAULT_METHODS = ['info', 'tree', 'read', 'write', 'create', 'mkdir', 'rename', 'duplicate', 'trash',
  'search', 'find', 'keep', 'history', 'lost', 'readVersion'];

/** session() → { vault, layout } of the open folder, or null on the welcome page. */
function registerIpc({ ipcMain, session, settings, folder, shell, isAppPage, allowedExternal, rebuild, reload, onSettings }) {
  const guard = (fn) => async (event, ...args) => {
    if (event.senderFrame?.parent || !isAppPage(event.senderFrame?.url || '')) return { ok: false, code: 'forbidden', message: 'Caller not allowed' };
    try {
      return await fn(...args);
    } catch (err) {
      return { ok: false, code: 'io', message: String(err?.message || err) };
    }
  };
  const open = (fn) => guard((...args) => {
    const now = session();
    return now ? fn(now, ...args) : { ok: false, code: 'not-found', message: 'No folder is open' };
  });

  for (const m of VAULT_METHODS) ipcMain.handle(`vault:${m}`, open(({ vault }, ...args) => vault[m](...args)));
  ipcMain.handle('vault:fileUrl', open(({ vault }, rel) => vault.fileUrl(rel)));
  ipcMain.handle('vault:showInFolder', open(async ({ vault }, rel) => {
    const r = await vault.absPath(rel);
    if (!r.ok) return r;
    shell.showItemInFolder(r.abs);
    return { ok: true };
  }));
  ipcMain.handle('layout:get', open(({ layout }) => layout.get()));
  ipcMain.handle('layout:set', open(({ layout }, value) => layout.set(value)));

  ipcMain.handle('settings:get', guard(async () => settings.get()));
  ipcMain.handle('settings:set', guard(async (patch) => {
    const r = settings.setFromRenderer(patch);
    if (r.ok) onSettings?.(r);
    return r;
  }));

  ipcMain.handle('folder:get', guard(() => folder.get()));
  ipcMain.handle('folder:choose', guard(() => folder.choose()));
  ipcMain.handle('folder:open', guard((index) => folder.open(index)));
  ipcMain.handle('folder:samples', guard(() => folder.samples()));

  ipcMain.handle('app:openExternal', guard(async (url) => {
    if (!allowedExternal(url)) return false;
    await shell.openExternal(String(url));
    return true;
  }));
  ipcMain.handle('app:rebuild', guard(() => rebuild()));
  ipcMain.handle('app:reload', guard(() => reload()));
}

module.exports = { registerIpc, VAULT_METHODS };
