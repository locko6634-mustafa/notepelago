'use strict';
// settings.json in the profile folder. The renderer may only change the keys listed here;
// vaultPath and mapRules decide what the main process reads and writes, so a page can never set them.
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 256 * 1024;

const flag = (v) => typeof v === 'boolean';
const text = (max) => (v) => typeof v === 'string' && v.length <= max;
const number = (min, max) => (v) => typeof v === 'number' && v >= min && v <= max;
const oneOf = (...values) => (v) => values.includes(v);
const list = (max, item) => (v) => Array.isArray(v) && v.length <= max && v.every(item);
const paths = (max) => list(max, text(1000));

/** Open tabs and panels of the notes workspace. */
const SESSION_KEYS = {
  expanded: paths(5000),
  tabs: paths(200),
  recent: paths(30),
  active: number(0, 200),
  leftPanel: oneOf('files', 'search', 'tags', 'bookmarks'),
  rightPanel: oneOf('backlinks', 'outgoing', 'outline'),
  leftOpen: flag,
  rightOpen: flag,
  leftW: number(180, 480),
  rightW: number(200, 520),
};
const isSession = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  && Object.entries(v).every(([key, value]) => Object.hasOwn(SESSION_KEYS, key) && SESSION_KEYS[key](value));

const RENDERER_KEYS = {
  language: oneOf('en', 'tr'),
  lowPower: flag,
  background: flag,
  paused: flag,
  workspace: isSession,
  bookmarks: paths(1000),
  dailyFolder: text(400),
  dailyFormat: text(80),
  dailyTemplate: text(400),
  templatesFolder: text(400),
  newNoteFolder: text(400),
  fontSize: number(11, 28),
  autosaveMs: number(300, 30000),
  defaultMode: oneOf('source', 'reading', 'split'),
  lineNumbers: flag,
  foldGutter: flag,
  readableLineLength: flag,
  spellcheck: flag,
};

function allowed(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'Expected an object';
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(RENDERER_KEYS, key)) return `Unknown setting: ${key.slice(0, 60)}`;
    if (value !== null && !RENDERER_KEYS[key](value)) return `Invalid value for ${key}`;
  }
  return '';
}

function createSettings(file) {
  let cache = null;

  function load() {
    if (cache) return cache;
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
      // A value of the wrong type falls back to its default.
      cache = v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).filter(([key, value]) => !Object.hasOwn(RENDERER_KEYS, key) || RENDERER_KEYS[key](value))) : {};
    } catch (err) {
      // A damaged file is kept aside so hand written rules are not lost.
      if (err.code !== 'ENOENT') try { fs.renameSync(file, `${file}.${Date.now()}.broken`); } catch { /* read-only profile */ }
      cache = {};
    }
    return cache;
  }

  const get = () => ({ ok: true, ...structuredClone(load()) });

  /** Shallow merge; a null value removes the key. */
  function set(patch) {
    const next = { ...load() };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete next[k]; else next[k] = v;
    }
    const json = JSON.stringify(next, null, 2);
    if (Buffer.byteLength(json) > MAX_BYTES) return { ok: false, code: 'invalid', message: 'Settings are too large' };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, json);
      fs.renameSync(tmp, file);
    } catch (err) {
      return { ok: false, code: 'io', message: err.message };
    }
    cache = next;
    return get();
  }

  return {
    get,
    set,
    /** The only way in for the renderer. */
    setFromRenderer(patch) {
      const problem = allowed(patch);
      return problem ? { ok: false, code: 'invalid', message: problem } : set(patch);
    },
  };
}

module.exports = { createSettings };
