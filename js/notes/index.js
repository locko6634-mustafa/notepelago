// Entry point of the notes workspace. Loaded lazily, opens full window over the map.
//   openWorkspace({ path?, switcher?, onToggle, onShowOnMap, onLowPower, refreshGraph })
//   closeWorkspace()
import { getBridge } from './core/bridge.js';

// editor.css and reading.css are loaded by the modules that need them.
const STYLES = ['css/notes/workspace.css'];

let ws = null;
let creating = null;
let hooks = {};

function loadStyles() {
  return Promise.all(STYLES.map((href) => {
    if (document.querySelector(`link[data-notes-css="${href}"]`)) return Promise.resolve();
    return new Promise((resolve) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.dataset.notesCss = href;
      link.addEventListener('load', resolve, { once: true });
      link.addEventListener('error', () => {
        console.warn('Stylesheet failed to load:', href);
        resolve();
      }, { once: true });
      document.head.append(link);
    });
  }));
}

/** Hooks are refreshed on every open; the workspace keeps calling the same object. */
const proxyHooks = {
  onToggle: (open) => hooks.onToggle?.(open),
  onShowOnMap: (id) => hooks.onShowOnMap?.(id),
  onLowPower: (on) => hooks.onLowPower?.(on),
};

export async function openWorkspace(opts = {}) {
  const { path, switcher, ...rest } = opts;
  hooks = { ...hooks, ...rest };
  if (!ws) {
    if (!creating) {
      creating = (async () => {
        await loadStyles();
        const { createWorkspace } = await import('./workspace.js');
        const created = await createWorkspace(document.body, proxyHooks);
        // In the browser the demo refreshes the map (in Electron the map listens itself).
        const bridge = await getBridge();
        if (bridge.demo) bridge.graph.onUpdated(() => hooks.refreshGraph?.());
        return created;
      })();
    }
    try {
      ws = await creating;
    } finally {
      creating = null;
    }
  }
  await ws.open({ path, switcher });
  return ws;
}

export async function closeWorkspace() {
  if (ws) await ws.close();
}
