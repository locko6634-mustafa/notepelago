// Settings store: defaults, change listeners and delayed writes on top of `settings.get/set`.
import { createEmitter, debounce } from './util.js';

export const DEFAULTS = {
  dailyFolder: 'daily',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: '',
  templatesFolder: 'Templates',
  newNoteFolder: '',
  fontSize: 15,
  lineNumbers: true,
  foldGutter: true,
  readableLineLength: false,
  spellcheck: false,
  autosaveMs: 1500,
  lowPower: false,
  defaultMode: 'source',
};

const strip = (obj) => {
  if (!obj || typeof obj !== 'object') return {};
  const { ok, code, message, ...rest } = obj;
  return ok === false ? {} : rest;
};

export async function createSettingsStore(bridge) {
  const ev = createEmitter();
  let raw = {};
  try {
    raw = strip(await bridge.settings.get());
  } catch (err) {
    console.warn('Settings could not be read:', err);
  }
  const values = { ...DEFAULTS, ...raw };
  let pending = {};

  const flush = debounce(async () => {
    const patch = pending;
    pending = {};
    if (!Object.keys(patch).length) return;
    try {
      const res = await bridge.settings.set(patch);
      if (res && res.ok === false) console.warn('Settings could not be saved:', res.message);
    } catch (err) {
      console.warn('Settings could not be saved:', err);
    }
  }, 400);

  return {
    /** Live object: ctx.settings */
    values,
    get: (k) => values[k],
    /** Applies a patch; `quiet` skips the listeners (used for session state). */
    set(patch, { quiet = false } = {}) {
      Object.assign(values, patch);
      Object.assign(pending, patch);
      flush();
      if (!quiet) ev.emit('change', { ...values });
    },
    onChange: (cb) => ev.on('change', cb),
    flush: () => Promise.resolve(flush.flush()),
    destroy() {
      flush.flush();
      ev.clear();
    },
  };
}
