// Drives the installed app from outside, with its normal profile. node drive.mjs <clean|before|leave-open|after> <shots>
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeSamples } from '../tools/sample-vault.mjs';

const [mode, shots] = process.argv.slice(2);
const exe = path.join(process.env.LOCALAPPDATA, 'Programs/Notepelago/Notepelago.exe');
const profile = path.join(process.env.APPDATA, 'notepelago');
const vault = path.join(process.env.RUNNER_TEMP, 'Made up notes');
const memo = path.join(process.env.RUNNER_TEMP, 'before.json');
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const ok = (name, fn) => { fn(); console.log(`ok   ${name}`); };
fs.mkdirSync(shots, { recursive: true });

async function start(port) {
  const child = spawn(exe, [`--remote-debugging-port=${port}`], { stdio: 'ignore', detached: true });
  child.unref();
  let page;
  for (let i = 0; i < 120 && !page; i += 1) {
    await wait(500);
    page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.startsWith('app://')), () => null);
  }
  assert.ok(page, 'the app opens a window');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    waiting.get(m.id)?.(m);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mine = ++id;
    const timer = setTimeout(() => reject(new Error(`no answer: ${method}`)), 60000);
    waiting.set(mine, (m) => { clearTimeout(timer); if (m.error) reject(new Error(m.error.message)); else resolve(m.result); });
    ws.send(JSON.stringify({ id: mine, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (expression, what = expression) => {
    for (let i = 0; i < 240; i += 1) {
      if (await js(`Boolean(${expression})`).catch(() => false)) return;
      await wait(250);
    }
    await shot('timeout');
    throw new Error(`timed out: ${what}`);
  };
  const shot = async (name) => fs.writeFileSync(path.join(shots, `${mode}-${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  const map = () => until("document.querySelector('.cover')?.hidden && document.querySelector('canvas')", 'the map');
  const type = async (note, text) => {
    await js(`import('/js/notes/index.js').then((m) => m.openWorkspace({ path: ${JSON.stringify(note)} })).then(() => true)`);
    await until("document.querySelector('.cm-content')", 'the editor');
    await wait(500);
    await js("document.querySelector('.cm-content').focus()");
    await send('Input.insertText', { text });
  };
  /** The normal way out: the window gets a close message. */
  const close = async () => {
    execFileSync('powershell', ['-NoProfile', '-Command', "Get-Process Notepelago | Where-Object MainWindowHandle -ne 0 | ForEach-Object { [void]$_.CloseMainWindow() }"]);
    for (let i = 0; i < 40; i += 1) {
      await wait(500);
      if (!execFileSync('tasklist', ['/fi', 'imagename eq Notepelago.exe']).toString().includes('Notepelago.exe')) return;
    }
    throw new Error('the app did not close');
  };
  return { js, until, shot, map, type, close, errors };
}
const hashes = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
  .map((f) => path.join(f.parentPath, f.name)).sort().map((f) => [path.relative(dir, f), crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
const layoutOf = () => { const all = JSON.parse(fs.readFileSync(path.join(profile, 'layout.json'), 'utf8')).vaults; return all[Object.keys(all).find((k) => path.resolve(k) === path.resolve(vault))]; };
const places = (l) => ({ islands: Object.fromEntries(Object.entries(l.islands).map(([k, o]) => [k, [o.x, o.z, o.r]]).sort()), houses: Object.fromEntries(Object.entries(l.houses).map(([k, h]) => [k, h.slice(0, 3)]).sort()) });
const recovery = () => fs.readdirSync(profile, { recursive: true }).filter((f) => /recover|history|version/i.test(f)).sort();

if (mode === 'clean') {
  ok('no profile before the first start', () => assert.equal(fs.existsSync(path.join(profile, 'settings.json')), false));
  const app = await start(9333);
  await app.until("[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Try it with sample notes')", 'the welcome page');
  await app.shot('welcome');
  ok('the first start asks for a folder', () => {});
  app.js("[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try it with sample notes').click()").catch(() => {});
  await app.map();
  await wait(4000);
  await app.shot('map');
  ok('the sample notes open as a map', () => {});
  const note = 'Self made.md';
  await app.js(`window.notepelago.vault.create(${JSON.stringify(note)}, '# Self made\\n')`);
  await app.type(note, 'typed in the installed app ');
  await app.shot('editor');
  await app.close();
  const file = path.join(profile, 'sample-notes', note);
  ok('typed text is on disk after closing', () => assert.match(fs.readFileSync(file, 'utf8'), /typed in the installed app/));
  const again = await start(9334);
  await again.map();
  ok('the second start opens the same folder', () => {});
  await again.close();
  ok('no errors in the page', () => assert.deepEqual([...app.errors, ...again.errors], []));
}

if (mode === 'before') {
  console.log(writeSamples(vault, 'en'), 'made-up notes');
  fs.writeFileSync(path.join(vault, 'Mine.md'), '# Mine\r\nT\u00fcrk\u00e7e: \u011f\u00fc\u015fi\u00f6\u00e7\r\n');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ vaultPath: vault, language: 'tr' }));
  const app = await start(9333);
  await app.map();
  await app.js("window.notepelago.vault.read('Mine.md').then((n) => window.notepelago.vault.rename('Mine.md', 'Mine 2.md', { updateLinks: true }))");
  await wait(4000);
  await app.type('Mine 2.md', 'written in 1.0.0 ');
  await wait(4000);
  await app.js("window.notepelago.settings.set({ bookmarks: ['Mine 2.md'] })").then((r) => console.log('bookmarks:', JSON.stringify(r?.ok ?? r)));
  await wait(4000);
  await app.shot('v100');
  await app.close();
  const s = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
  console.log('1.0.0 settings keys:', Object.keys(s).join(', '));
  fs.writeFileSync(memo, JSON.stringify({ notes: hashes(vault), places: places(layoutOf()), workspace: s.workspace, bookmarks: s.bookmarks, recovery: recovery() }));
  ok('1.0.0 has notes, places, a tab, a bookmark and recovery copies', () => { assert.ok(s.workspace?.tabs?.length); assert.equal(s.bookmarks?.length, 1); assert.ok(recovery().length); });
}

if (mode === 'leave-open') {
  const app = await start(9333);
  await app.map();
  const note = 'Open during setup.md';
  await app.js(`window.notepelago.vault.create(${JSON.stringify(note)}, '# Open during setup\\n')`);
  await app.type(note, 'typed right before setup ');
  await wait(3000);
  console.log('1.0.0 stays open');
  process.exit(0);
}

if (mode === 'after') {
  const old = JSON.parse(fs.readFileSync(memo, 'utf8'));
  const same = (what) => {
    const now = hashes(vault);
    const extra = Object.keys(now).filter((f) => !(f in old.notes));
    for (const [f, h] of Object.entries(old.notes)) assert.equal(now[f], h, `${what}: ${f}`);
    return extra;
  };
  ok('setup did not touch a note', () => assert.deepEqual(same('setup'), ['Open during setup.md']));
  ok('text typed right before setup is on disk', () => assert.match(fs.readFileSync(path.join(vault, 'Open during setup.md'), 'utf8'), /typed right before setup/));
  ok('recovery copies are still there', () => { const now = new Set(recovery()); for (const f of old.recovery) assert.ok(now.has(f), f); });
  const app = await start(9335);
  await app.map();
  await wait(5000);
  await app.shot('v110');
  ok('1.1.0 opens the remembered folder in the remembered language', () => {});
  const info = await app.js("Promise.all([window.notepelago.settings.get(), window.notepelago.folder.get()]).then(([s, f]) => ({ language: s.language, bookmarks: s.bookmarks, tabs: s.workspace?.tabs, name: f.name }))");
  console.log(JSON.stringify(info));
  ok('settings, bookmark and tabs moved over', () => { assert.equal(info.language, 'tr'); assert.deepEqual(info.bookmarks, old.bookmarks); assert.equal(info.name, 'Made up notes'); for (const t of old.workspace.tabs) assert.ok(info.tabs.includes(t), t); });
  const now = places(layoutOf());
  ok('no island and no house has moved', () => {
    for (const [k, v] of Object.entries(old.places.islands)) assert.deepEqual(now.islands[k]?.slice(0, 2), v.slice(0, 2), k);
    for (const [k, v] of Object.entries(old.places.houses)) assert.deepEqual(now.houses[k], v, k);
    console.log(`     ${Object.keys(old.places.islands).length} islands, ${Object.keys(old.places.houses).length} houses`);
  });
  ok('opening did not touch a note', () => same('opening'));
  const versions = await app.js("window.notepelago.vault.history('Mine 2.md').then((h) => h.versions.length)");
  ok('1.1.0 lists the recovery copies of 1.0.0', () => assert.ok(versions > 0, String(versions)));
  await app.type('Mine 2.md', 'written in 1.1.0 ');
  await app.shot('editor');
  await app.close();
  ok('writing in 1.1.0 keeps the old text', () => { const t = fs.readFileSync(path.join(vault, 'Mine 2.md'), 'utf8'); assert.match(t, /written in 1\.1\.0/); assert.match(t, /written in 1\.0\.0/); assert.match(t, /T\u00fcrk\u00e7e: \u011f\u00fc\u015fi\u00f6\u00e7\r\n/); });
  ok('no errors in the page', () => assert.deepEqual(app.errors, []));
}
process.exit(0);
