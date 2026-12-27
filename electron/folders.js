'use strict';
// Which folder is open: remembered path, folders known to Obsidian, the sample notes.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const expandHome = (p) => path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir()));
/** Short stable name for files that belong to one notes folder. */
const folderId = (root) => crypto.createHash('sha256').update(root).digest('hex').slice(0, 16);

/** Existing vault folders from Obsidian's own list; only paths are read. */
function obsidianVaults(configFile) {
  try {
    const { vaults } = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    return Object.values(vaults ?? {}).filter((v) => typeof v?.path === 'string')
      .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)).map((v) => path.resolve(v.path)).filter(isDir).slice(0, 6)
      .map((p) => ({ name: path.basename(p), path: p }));
  } catch {
    return [];
  }
}

/** The app keeps its own files out of the notes, so neither may contain the other. */
function overlaps(a, b) {
  const inside = (x, y) => { const r = path.relative(x, y); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
  return inside(a, b) || inside(b, a);
}

module.exports = { isDir, expandHome, folderId, obsidianVaults, overlaps };
