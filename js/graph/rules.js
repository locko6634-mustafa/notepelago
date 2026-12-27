// How a notes folder becomes a map. Every default works on an ordinary folder of Markdown files;
// people with their own conventions override single keys with `mapRules` in settings.json (docs/map-rules.md).

export const DEFAULT_RULES = {
  /** Make every folder an island. When off, only islandRoots, folderIslands and note fields do. */
  autoIslands: true,
  /** Folders that are not islands themselves: each of their subfolders is one. */
  islandRoots: [],
  /** { "Folder/": "island-key" } */
  folderIslands: {},
  /** { "island-key": "Shown name" } */
  labels: {},
  /** Frontmatter fields that put a note on an island, creating the island if needed. */
  islandFields: ['island'],
  /** Frontmatter fields that put a note on an island only if that island already exists. */
  linkFields: ['project'],
  /** Frontmatter fields used as the title before the first heading. */
  titleFields: ['title'],
  /** A tag shared by three or more notes outside every folder becomes their island. */
  tagIslands: true,
  /** Path prefixes of machine written files: listed in the harbour log, never a house. */
  records: [],
  /** Instruction files for coding agents in the root are records too. */
  recordNotes: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'],
  /** Folder names left out of the map, compared without case. */
  skipFolders: ['templates', '_templates', 'node_modules'],
  /** Every open note in these folders is a task, with or without a date. */
  taskFolders: ['tasks'],
  /** "- [ ] Call the mason 📅 2027-03-01" lines are tasks. */
  checkboxTasks: true,
  /** Take dates from git history when a note has none (runs git in the folder; only for repositories you trust). */
  gitDates: false,
  /** Globs that the app opens but never writes. */
  readOnly: [],
};

const isText = (v) => typeof v === 'string' && v.length > 0 && v.length <= 300;

/** Keeps known keys of the right type; anything else falls back to the default. */
export function normalizeRules(raw) {
  const out = structuredClone(DEFAULT_RULES);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, base] of Object.entries(DEFAULT_RULES)) {
    const value = raw[key];
    if (typeof base === 'boolean') {
      if (typeof value === 'boolean') out[key] = value;
    } else if (Array.isArray(base)) {
      if (Array.isArray(value)) out[key] = value.filter(isText).slice(0, 200);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = Object.fromEntries(Object.entries(value).filter(([k, v]) => isText(k) && isText(v)).slice(0, 200));
    }
  }
  return out;
}
