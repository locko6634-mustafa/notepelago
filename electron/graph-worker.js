'use strict';
// Worker thread: reads every Markdown file of the folder and writes the graph. Never writes into the notes folder.
const { parentPort, workerData } = require('node:worker_threads');
const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { buildGraph, isSkipped, GRAPH_VERSION } = require('../js/graph/build.js');
const { localDay } = require('../js/graph/markdown.js');
const { normalizeRules } = require('../js/graph/rules.js');

const MAX_FILE = 5 * 1024 * 1024;
const AT_ONCE = 32;

async function listNotes(root, rules) {
  const out = [];
  const walk = async (dir, rel) => {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      // Cloud placeholders on Windows can look like links; lstat tells them apart.
      const kind = e.isSymbolicLink() ? await fsp.lstat(abs).catch(() => null) : e;
      if (!kind || kind.isSymbolicLink()) continue;
      if (kind.isDirectory()) {
        if (!isSkipped(`${at}/x`, rules)) await walk(abs, at);
      } else if (kind.isFile() && /\.md$/i.test(e.name) && !isSkipped(at, rules)) out.push({ path: at, abs });
    }
  };
  await walk(root, '');
  return out;
}

async function readNotes(list) {
  const files = [];
  let next = 0;
  const lane = async () => {
    while (next < list.length) {
      const { path: rel, abs } = list[next++];
      try {
        const st = await fsp.stat(abs);
        if (st.size <= MAX_FILE) files.push({ path: rel, text: await fsp.readFile(abs, 'utf8'), modified: localDay(st.mtime) });
      } catch { /* deleted meanwhile, or an offline cloud file */ }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lane));
  return files;
}

/**
 * First and last commit day of every file (mapRules.gitDates). Off by default: a repository's own config can name
 * programs for git to run, so the user has to say that this folder can be trusted.
 */
async function gitDays(root) {
  const git = (...args) => new Promise((resolve, reject) => {
    execFile('git', ['-C', root, '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...args], {
      maxBuffer: 256 * 1024 * 1024, timeout: 60000, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
  try {
    const prefix = (await git('rev-parse', '--show-prefix')).trim();
    const strip = (p) => (p.startsWith(prefix) ? p.slice(prefix.length) : p);
    const [log, tracked, status] = await Promise.all([
      git('log', '--no-show-signature', '--no-renames', '--name-status', '-z', '--date=format-local:%Y-%m-%d', '--format=%x01%cd', '--', '.'),
      git('ls-files', '-z', '--', '.'),
      git('status', '--porcelain=v1', '--no-renames', '-z', '-uall', '--', '.'),
    ]);
    const days = new Map();
    for (const commit of log.split('\x01').slice(1)) {            // newest first
      const [head, ...fields] = commit.split('\0');
      const day = head.trim().slice(0, 10);
      const rest = fields.map((f) => f.replace(/^\n+|\n+$/g, ''));
      for (let i = 0; i + 1 < rest.length; i += 2) {
        const file = strip(rest[i + 1]);
        if (rest[i] && file) days.set(file, { first: day, last: days.get(file)?.last ?? day });
      }
    }
    const known = new Set(tracked.split('\0').filter(Boolean).map(strip));
    const dirty = new Set(status.split('\0').filter((e) => e.length > 3).map((e) => strip(e.slice(3))));
    return (file) => {
      const d = known.has(file) ? days.get(file) : undefined;
      return d && dirty.has(file) ? { first: d.first } : d;
    };
  } catch {
    return () => undefined;
  }
}

async function run({ root, output, rules: raw, language }) {
  const rules = normalizeRules(raw);
  await fsp.access(root);
  const [files, git, before] = await Promise.all([
    listNotes(root, rules).then(readNotes),
    rules.gitDates ? gitDays(root) : () => undefined,
    fsp.readFile(output, 'utf8').then(JSON.parse).catch(() => null),
  ]);
  for (const f of files) f.git = git(f.path);
  const graph = buildGraph({ files, vault: path.basename(root) || root, rules: raw, language, previous: before?.version === GRAPH_VERSION ? before : null });
  await fsp.mkdir(path.dirname(output), { recursive: true });
  const tmp = `${output}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(graph));
  await fsp.rename(tmp, output);
  return { pages: graph.pages.length, islands: graph.topics.length };
}

run(workerData).then((r) => parentPort.postMessage({ ok: true, ...r }), (err) => parentPort.postMessage({ ok: false, code: 'io', message: err.message }));
