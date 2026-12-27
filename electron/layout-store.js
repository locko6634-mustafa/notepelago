'use strict';
// Lasting positions of islands and houses in one JSON file, kept per vault root.
// Writes are atomic. A broken file is set aside and get() returns null; the UI then builds a new layout.
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 16 * 1024 * 1024;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : null);

function createLayoutStore(file, root) {
  function load() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
      if (err.code === 'ENOENT') return {};
      throw err;                                   // never overwrite a file we could not read
    }
    try {
      const v = JSON.parse(text);
      if (isObj(v) && isObj(v.vaults)) return v.vaults;
    } catch { /* set aside below */ }
    fs.renameSync(file, file.replace(/\.json$/, '') + '.broken.json');
    return {};
  }

  return {
    get() {
      try { return { ok: true, layout: own(load(), root) }; } catch (err) { return { ok: false, code: 'io', message: err.message }; }
    },
    set(layout) {
      if (!isObj(layout)) return { ok: false, code: 'invalid', message: 'Layout must be an object' };
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        const text = JSON.stringify({ vaults: { ...load(), [root]: layout } });
        if (Buffer.byteLength(text) > MAX_BYTES) return { ok: false, code: 'invalid', message: 'Layout is too large' };
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(tmp, text);
        fs.renameSync(tmp, file);
        return { ok: true };
      } catch (err) {
        return { ok: false, code: 'io', message: err.message };
      }
    },
  };
}

module.exports = { createLayoutStore };
