'use strict';
// settings.json in the profile folder. The renderer may only change the keys listed here;
// vaultPath and mapRules decide what the main process reads and writes, so a page can never set them.
// Tabs, bookmarks and folder names belong to one notes folder and are kept per folder, under `folders`.
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024;
const MAX_FOLDERS = 30;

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

const FOLDER_KEYS = new Set(['workspace', 'bookmarks', 'dailyFolder', 'dailyFormat', 'dailyTemplate', 'templatesFolder', 'newNoteFolder']);

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/** A value of the wrong type falls back to its default. */
const valid = (values) => Object.fromEntries(Object.entries(values)
  .filter(([key, value]) => !Object.hasOwn(RENDERER_KEYS, key) || RENDERER_KEYS[key](value)));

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
  let folder = '';        // id of the open notes folder
  let defaults = {};      // what the folder itself says, used until the user chooses something else

  function load() {
    if (cache) return cache;
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
      cache = isObject(v) ? valid(v) : {};
      if (Object.hasOwn(cache, 'folders')) {
        cache.folders = isObject(cache.folders)
          ? Object.fromEntries(Object.entries(cache.folders).filter(([, one]) => isObject(one)).map(([id, one]) => [id, valid(one)])) : {};
      }
    } catch (err) {
      // A damaged file is kept aside so hand written rules are not lost.
      if (err.code !== 'ENOENT') try { fs.renameSync(file, `${file}.${Date.now()}.broken`); } catch { /* read-only profile */ }
      cache = {};
    }
    return cache;
  }

  /** Values as the page sees them: those of the open folder lie over the common ones. */
  function get() {
    const { folders, ...common } = load();
    return { ok: true, ...structuredClone({ ...common, ...defaults, ...(folder ? folders?.[folder] : null) }) };
  }

  /** Shallow merge; a null value removes the key. */
  function set(patch) {
    const next = { ...load() };
    const { [folder]: mine = {}, ...others } = next.folders ?? {};
    const own = { ...mine };
    for (const [k, v] of Object.entries(patch)) {
      const target = folder && FOLDER_KEYS.has(k) ? own : next;
      if (v === null) delete target[k]; else target[k] = v;
    }
    // The open folder is written last, so the first ones are those not used for the longest time.
    const rest = Object.entries(others).slice(folder ? 1 - MAX_FOLDERS : -MAX_FOLDERS);
    const write = () => {
      const all = folder && Object.keys(own).length ? [...rest, [folder, own]] : rest;
      if (all.length) next.folders = Object.fromEntries(all); else delete next.folders;
      return JSON.stringify(next, null, 2);
    };
    let json = write();
    while (Buffer.byteLength(json) > MAX_BYTES && rest.length) {
      rest.shift();
      json = write();
    }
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
    /** Another notes folder is open. Values that version 1.0 saved without a folder go to `owner`, the folder it had open. */
    useFolder(id, fromFolder = {}, owner = id) {
      folder = id;
      defaults = valid(fromFolder);
      const values = load();
      const old = Object.keys(values).filter((key) => FOLDER_KEYS.has(key));
      if (!old.length) return;
      cache = Object.fromEntries(Object.entries(values).filter(([key]) => !FOLDER_KEYS.has(key)));
      cache.folders = { ...values.folders, [owner]: { ...Object.fromEntries(old.map((key) => [key, values[key]])), ...values.folders?.[owner] } };
    },
    /** The only way in for the renderer. */
    setFromRenderer(patch) {
      const problem = allowed(patch);
      return problem ? { ok: false, code: 'invalid', message: problem } : set(patch);
    },
  };
}

module.exports = { createSettings };
