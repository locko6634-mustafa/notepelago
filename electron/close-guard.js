'use strict';
// Before the window closes or reloads, the page is asked whether unsaved notes may be left.
//   true → go on, false → stay. No answer for 10 s → the user decides; when the system is shutting down, nobody is asked.
const { app, dialog, ipcMain } = require('electron');

const ASK_TIMEOUT_MS = 10000;
const FORCE_WINDOW_MS = 2000;      // a second close attempt this soon closes without waiting

function createCloseGuard({ t, log, onClosing }) {
  let win = null;
  let listeners = 0;               // registered in the page; reset by every navigation
  let seq = 0;
  let asking = null;
  let openDialog = null;
  let allowClose = false;
  let quitting = false;
  let userQuit = false;
  let silent = false;              // session end or a signal: no dialog
  let lastAttempt = 0;
  const pending = new Map();
  const hooks = {};                // self-test only: { dialog(reason) → Promise<0 | 1> }

  const alive = () => win && !win.isDestroyed();

  ipcMain.on('lifecycle:count', (event, count) => {
    if (alive() && event.sender === win.webContents) listeners = Math.max(0, Number(count) || 0);
  });
  ipcMain.on('lifecycle:reply', (event, msg) => {
    if (!alive() || event.sender !== win.webContents || !msg) return;
    pending.get(msg.id)?.(msg.result !== false);
  });

  async function askUser(reason, signal) {
    if (hooks.dialog) return hooks.dialog(reason);
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Notepelago',
      message: t('Your notes may still be saving.'),
      detail: reason === 'reload' ? t('Reload the window anyway?') : t('Close the app anyway?'),
      buttons: [t('Wait'), reason === 'reload' ? t('Reload anyway') : t('Close anyway')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    });
    return r.response;
  }

  function ask(reason) {
    if (!alive() || listeners === 0 || win.webContents.isCrashed()) return Promise.resolve(true);
    if (asking) return asking;
    const id = ++seq;
    asking = new Promise((resolve) => {
      let timer = null;
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        pending.delete(id);
        clearTimeout(timer);
        openDialog?.abort();
        openDialog = null;
        resolve(result);
      };
      const late = async () => {
        if (silent || !alive()) { finish(true); return; }
        openDialog = new AbortController();
        const choice = await askUser(reason, openDialog.signal).catch(() => 0);
        openDialog = null;
        if (choice === 1) finish(true);
        else if (!settled) timer = setTimeout(late, ASK_TIMEOUT_MS);
      };
      timer = setTimeout(late, ASK_TIMEOUT_MS);
      pending.set(id, finish);
      win.webContents.send('lifecycle:beforeClose', { id, reason });
    }).then((result) => {
      asking = null;
      log(`close handshake: ${reason} → ${result}`);
      return result;
    });
    return asking;
  }

  function closeNow() {
    // destroy(): after a prevented close, close() and app.quit() are not always raised again.
    allowClose = true;
    onClosing(win);
    win.destroy();
  }

  function onClose(event) {
    if (allowClose) { onClosing(win); return; }
    event.preventDefault();
    const now = Date.now();
    if (asking && now - lastAttempt < FORCE_WINDOW_MS) { closeNow(); return; }
    lastAttempt = now;
    if (asking) return;
    const quit = quitting;
    ask(quit ? 'quit' : 'close').then((ok) => {
      if (!alive()) return;
      if (ok) {
        closeNow();
        if (quit) app.quit();
        return;
      }
      quitting = false;
      userQuit = false;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
  }

  app.on('before-quit', () => {
    quitting = true;
    if (userQuit || allowClose || silent) return;
    silent = true;
    openDialog?.abort();
  });

  return {
    /** @param {import('electron').BrowserWindow} next */
    watch(next) {
      win = next;
      win.on('close', onClose);
      win.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) listeners = 0; });
      win.webContents.on('render-process-gone', () => { listeners = 0; });
    },
    ask,
    askUser,
    hooks,
    quit() {
      userQuit = true;
      app.quit();
    },
  };
}

module.exports = { createCloseGuard };
