'use strict';
// Sandboxed preload: the page only ever sees window.notepelago.
const { contextBridge, ipcRenderer } = require('electron');

// Close handshake: the window closes when every listener answers true; false or an error cancels.
const closeCallbacks = new Set();
ipcRenderer.on('lifecycle:beforeClose', async (_e, msg) => {
  const results = await Promise.all([...closeCallbacks].map(async (cb) => {
    try { return (await cb(msg.reason)) !== false; } catch { return false; }
  }));
  ipcRenderer.send('lifecycle:reply', { id: msg.id, result: results.every(Boolean) });
});

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('notepelago', {
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', String(url)),
  /** Scans the folder again; graph.onUpdated fires when the new map data is ready. */
  rebuild: call('app:rebuild'),
  /** Reloads the interface after asking about unsaved notes. Resolves false if the user stayed. */
  reload: call('app:reload'),
  vault: {
    info: call('vault:info'),
    tree: call('vault:tree'),
    read: call('vault:read'),
    write: call('vault:write'),
    create: call('vault:create'),
    mkdir: call('vault:mkdir'),
    rename: call('vault:rename'),
    duplicate: call('vault:duplicate'),
    trash: call('vault:trash'),
    search: call('vault:search'),
    /** Notes that hold every word: { results: [{ path, line, text }], truncated } */
    find: call('vault:find'),
    keep: call('vault:keep'),
    history: call('vault:history'),
    /** Files with saved versions that are no longer in the folder: { files: [{ path, time }] } */
    lost: call('vault:lost'),
    readVersion: call('vault:readVersion'),
    showInFolder: call('vault:showInFolder'),
    /** 'app://notepelago/vault/…' or { ok: false, code, message } */
    fileUrl: (p) => ipcRenderer.invoke('vault:fileUrl', p).then((r) => (r && r.ok ? r.url : r)),
    onChange: (cb) => subscribe('vault:change', cb),
  },
  graph: {
    onUpdated: (cb) => subscribe('graph:updated', () => cb()),
  },
  lifecycle: {
    /** cb('close' | 'quit' | 'reload') → boolean | Promise<boolean>. Returns the function that unsubscribes. */
    onBeforeClose: (cb) => {
      if (typeof cb !== 'function') return () => {};
      closeCallbacks.add(cb);
      ipcRenderer.send('lifecycle:count', closeCallbacks.size);
      return () => {
        if (closeCallbacks.delete(cb)) ipcRenderer.send('lifecycle:count', closeCallbacks.size);
      };
    },
  },
  layout: { get: call('layout:get'), set: call('layout:set') },
  settings: { get: call('settings:get'), set: call('settings:set') },
  folder: {
    /** { ok, name, path, missing, found: [{ name, path }] } */
    get: call('folder:get'),
    /** System folder dialog → { ok, cancelled? } */
    choose: call('folder:choose'),
    /** Opens one of the folders listed in get().found by its index. */
    open: call('folder:open'),
    /** Opens a writable copy of the sample notes. */
    samples: call('folder:samples'),
  },
});
