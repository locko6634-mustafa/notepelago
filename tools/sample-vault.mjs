// Sample notes for the demo, the first launch and screenshots. Dates in samples/ are relative
// ({{day-3}}, {{day+5}}), so the archipelago looks lived in on whatever day it is opened.
//   node tools/sample-vault.mjs <empty folder> [--lang en|tr]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fillDates } from '../js/graph/sample-dates.js';

const SAMPLES = fileURLToPath(new URL('../samples/', import.meta.url));
const LANGUAGES = ['en', 'tr'];

export { fillDates };

/** Every sample note of a language: [{ path, text }], POSIX paths, sorted, dates filled in (today = null keeps the placeholders). */
export function readSamples(language = 'en', today = new Date()) {
  if (!LANGUAGES.includes(language)) throw new Error(`No sample notes for language: ${language}`);
  const root = path.join(SAMPLES, language);
  const notes = [];
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.md')) notes.push({ path: child, text: today ? fillDates(read(child), today) : read(child) });
    }
  };
  walk('');
  return notes.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Writes the sample notes into a new or empty folder and returns how many. Throws if the folder has anything in it. */
export function writeSamples(dir, language = 'en', today = new Date()) {
  const root = path.resolve(dir);
  if (fs.existsSync(root) && fs.readdirSync(root).length) throw new Error(`Folder is not empty, nothing was written: ${root}`);
  const notes = readSamples(language, today);
  for (const note of notes) {
    const file = path.join(root, note.path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, note.text, { flag: 'wx' });
  }
  return notes.length;
}

function main(args) {
  const at = args.indexOf('--lang');
  const language = at < 0 ? 'en' : args[at + 1];
  const [dir, ...extra] = at < 0 ? args : args.toSpliced(at, 2);
  if (!dir || dir.startsWith('-') || extra.length || !LANGUAGES.includes(language)) {
    console.error('Usage: node tools/sample-vault.mjs <empty folder> [--lang en|tr]');
    process.exitCode = 1;
    return;
  }
  try {
    console.log(`${writeSamples(dir, language)} notes written to ${path.resolve(dir)}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
