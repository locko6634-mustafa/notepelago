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

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}; } catch { return {}; } };
const vaultFolder = (v) => (typeof v === 'string' && v.trim() && !v.includes('..') ? v.trim().replace(/^\/+|\/+$/g, '') : undefined);
// Obsidian writes dates with every token of Moment.js; other formats than these would give wrong file names.
const DAY_FORMAT = /^(?:YYYY|MM|DD|[\d .,_-])+$/;

/** Daily notes, templates and new note folder that an Obsidian vault already uses. Its settings are only read. */
function obsidianDefaults(root) {
  const read = (name) => readJson(path.join(root, '.obsidian', name));
  const daily = read('daily-notes.json');
  const app = read('app.json');
  const template = vaultFolder(daily.template);
  const format = typeof daily.format === 'string' ? daily.format.trim() : '';
  const values = {
    // no folder means the top of the vault
    dailyFolder: Object.keys(daily).length ? vaultFolder(daily.folder || '/') : undefined,
    dailyFormat: format.includes('YYYY') && DAY_FORMAT.test(format) ? format : undefined,
    dailyTemplate: template && (/\.md$/i.test(template) ? template : `${template}.md`),
    templatesFolder: vaultFolder(read('templates.json').folder),
    newNoteFolder: app.newFileLocation === 'folder' ? vaultFolder(app.newFileFolderPath) : undefined,
  };
  return Object.fromEntries(Object.entries(values).filter(([key, v]) => v || (key === 'dailyFolder' && v === '')));
}

/** The app keeps its own files out of the notes, so neither may contain the other. */
function overlaps(a, b) {
  const inside = (x, y) => { const r = path.relative(x, y); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
  return inside(a, b) || inside(b, a);
}

module.exports = { isDir, expandHome, folderId, obsidianDefaults, obsidianVaults, overlaps };
