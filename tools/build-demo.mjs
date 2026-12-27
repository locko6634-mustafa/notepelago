// Builds the browser demo into dist/demo: static files only, works from any folder of a web server.
//   npm run demo
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readSamples } from './sample-vault.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT = path.join(ROOT, 'dist', 'demo');
const { APP_CSP } = createRequire(import.meta.url)('../electron/protocol.js');

fs.rmSync(OUT, { recursive: true, force: true });
const skip = (src) => /\.test\.mjs$|[\\/]welcome\.(?:js|css)$/.test(src);
for (const dir of ['js', 'css', 'vendor']) fs.cpSync(path.join(ROOT, dir), path.join(OUT, dir), { recursive: true, filter: (src) => !skip(src) });
fs.cpSync(path.join(ROOT, 'assets/icon.svg'), path.join(OUT, 'assets/icon.svg'));
// .txt: some web servers do not publish Markdown files, and the notices have to go along
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) fs.cpSync(path.join(ROOT, file), path.join(OUT, `${path.parse(file).name}.txt`));

fs.mkdirSync(path.join(OUT, 'data'));
for (const language of ['en', 'tr']) {
  fs.writeFileSync(path.join(OUT, 'data', `samples-${language}.json`), JSON.stringify(readSamples(language, null)));
}

const swap = (text, from, to) => {
  if (!text.includes(from)) throw new Error(`index.html no longer contains: ${from}`);
  return text.replace(from, to);
};
// frame-ancestors has no meaning in a meta tag
const csp = APP_CSP.split('; ').filter((rule) => !rule.startsWith('frame-ancestors')).join('; ');
let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
html = swap(html, '<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${csp}">`);
html = swap(html, '<title>Notepelago</title>', '<title>Notepelago demo</title>\n  <meta name="description" content="Try Notepelago in the browser: Markdown notes as a 3D archipelago, with made-up notes.">');
html = swap(html, '<script type="module" src="js/boot.js">', '<link rel="stylesheet" href="css/demo.css">\n  <script type="module" src="js/demo/boot.js">');
fs.writeFileSync(path.join(OUT, 'index.html'), html);

const size = fs.readdirSync(OUT, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
  .reduce((sum, f) => sum + fs.statSync(path.join(f.parentPath, f.name)).size, 0);
console.log(`${path.relative(process.cwd(), OUT)}: ${(size / 1e6).toFixed(1)} MB`);
