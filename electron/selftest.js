'use strict';
// End to end test inside the real app, started by tools/selftest.mjs. It writes and deletes notes, so it only runs
// in a folder that carries the marker file, or from the welcome page of a separate profile.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { app } = require('electron');

const MARKER = '.notepelago-selftest';
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Runs in the page: file API, settings, network and the sandbox of files from the notes folder. */
async function inPage() {
  const { vault, settings, graph } = window.notepelago;
  const out = {};
  out.traversal = (await vault.read('../outside.md')).code;
  out.absolute = (await vault.read('C:/Windows/win.ini')).code;
  out.created = (await vault.create('Self test/first.md', '# First\n')).ok;
  out.again = (await vault.create('Self test/first.md', 'x')).code;
  await vault.create('Self test/second.md', 'see [[first]] and [it](first.md)\n');
  const before = await vault.read('Self test/first.md');
  out.saved = (await vault.write('Self test/first.md', '# First\r\nmine\r\n', before.sha256)).ok;
  const late = await vault.write('Self test/first.md', 'overwrites silently', before.sha256);
  out.conflict = [late.code, late.current?.content];
  const versions = (await vault.history('Self test/first.md')).versions;
  out.version = (await vault.readVersion('Self test/first.md', versions[0].id)).content;
  out.renamed = (await vault.rename('Self test/first.md', 'Self test/renamed.md', { updateLinks: true })).ok;
  out.link = (await vault.read('Self test/second.md')).content;

  out.setFolder = (await settings.set({ vaultPath: 'C:/' })).code;
  out.setRules = (await settings.set({ mapRules: {} })).code;
  out.setBadLanguage = (await settings.set({ language: '../../x' })).code;
  out.setPower = (await settings.set({ lowPower: true })).lowPower;
  await settings.set({ lowPower: null });

  out.network = await fetch('https://example.com/').then(() => 'reached', () => 'blocked');
  out.picture = await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve('loaded');
    img.onerror = () => resolve('blocked');
    img.src = 'https://example.com/a.png';
  });
  out.files = await Promise.all(['electron/main.js', 'package.json', 'js/../package.json', 'js/%2e%2e%2fpackage.json', 'vault/note.md', 'vault/..%2F..%2Fx.svg'].map((p) => fetch(`/${p}`).then((r) => r.status, () => 0)));
  const svg = await fetch(await vault.fileUrl('evil.svg'));
  out.svg = [svg.status, svg.headers.get('content-security-policy'), svg.headers.get('x-content-type-options')];
  out.inline = await new Promise((resolve) => {
    const script = document.createElement('script');
    script.textContent = 'window.__inline = true';
    document.head.append(script);
    setTimeout(() => resolve(Boolean(window.__inline)), 100);
  });
  out.node = [typeof window.require, typeof window.process];
  // a change on disk reaches the map by itself
  out.updated = await new Promise((resolve) => {
    const stop = graph.onUpdated(async () => {
      const { pages } = await (await fetch('/data/graph.json', { cache: 'no-store' })).json();
      if (!pages.some((p) => p.id === 'Self test/third')) return;
      stop();
      resolve(true);
    });
    vault.create('Self test/third.md', '# Third\n');
    setTimeout(() => resolve(false), 15000);
  });
  return out;
}

/** Runs in the page: waits until fn() is truthy. */
const until = (condition, ms = 30000) => `new Promise((resolve, reject) => {
  const started = Date.now();
  const timer = setInterval(() => {
    if (${condition}) { clearInterval(timer); resolve(true); }
    else if (Date.now() - started > ${ms}) { clearInterval(timer); reject(new Error(${JSON.stringify(`Timed out: ${condition}`)} + ' (hidden: ' + document.hidden + ', cover: ' + document.querySelector('.cover')?.textContent + ')')); }
  }, 50);
})`;
const button = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)} && b.checkVisibility())`;
const MAP_READY = "document.querySelector('.cover')?.hidden && document.querySelector('canvas')";

async function folderTests({ win, root, guard, reloadUi }, check) {
  const js = (code) => win.webContents.executeJavaScript(code, true);
  await js(until(MAP_READY));
  check('the map is drawn', () => {});

  const r = await js(`(${inPage})()`);
  check('paths outside the folder are refused', () => assert.deepEqual([r.traversal, r.absolute], ['forbidden', 'forbidden']));
  check('an existing note is not created again', () => assert.deepEqual([r.created, r.again], [true, 'exists']));
  check('a note changed elsewhere is not overwritten', () => assert.deepEqual([r.saved, r.conflict], [true, ['conflict', '# First\r\nmine\r\n']]));
  check('the earlier version is kept', () => assert.equal(r.version, '# First\n'));
  check('renaming updates links', () => assert.deepEqual([r.renamed, r.link], [true, 'see [[renamed]] and [it](renamed.md)\n']));
  check('the page cannot choose the folder or the rules', () => assert.deepEqual([r.setFolder, r.setRules, r.setBadLanguage, r.setPower], ['invalid', 'invalid', 'invalid', true]));
  check('nothing reaches the network', () => assert.deepEqual([r.network, r.picture], ['blocked', 'blocked']));
  check('only interface files and pictures are served', () => assert.ok(r.files.every((s) => s >= 400), String(r.files)));
  check('files from the notes folder are sandboxed', () => {
    assert.equal(r.svg[0], 200);
    assert.match(r.svg[1], /default-src 'none'.*sandbox/);
    assert.equal(r.svg[2], 'nosniff');
  });
  check('inline scripts and Node are out of reach', () => assert.deepEqual([r.inline, r.node], [false, ['undefined', 'undefined']]));
  check('the map follows changes', () => assert.equal(r.updated, true));

  // the user's way: write in the editor, then reload at once; the text must be on disk
  await js("import('/js/notes/index.js').then((m) => m.openWorkspace({ path: 'Self test/third.md' })).then(() => true)");
  await js(until("document.querySelector('.cm-content')"));
  await js("document.querySelector('.cm-content').focus()");
  await win.webContents.insertText('typed just before the reload ');
  await wait(50);
  const reloaded = await reloadUi();
  check('unsaved text is saved before a reload', () => {
    assert.equal(reloaded, true);
    assert.match(fs.readFileSync(path.join(root, 'Self test', 'third.md'), 'utf8'), /typed just before the reload/);
  });
  await wait(300);
  await js(until(MAP_READY));
  const { workspace } = await js('window.notepelago.settings.get()');
  check('open tabs are remembered', () => assert.deepEqual(workspace?.tabs, ['Self test/third.md']));

  // text that cannot be saved is copied while the question is open; closing the last tab leaves a usable page
  await js("import('/js/notes/index.js').then((m) => m.openWorkspace({ path: 'Self test/third.md' })).then(() => true)");
  await js(until("document.querySelector('.cm-content')"));
  await js("document.querySelector('.cm-content').focus()");
  // typed first: a change from outside is loaded at once when nothing is unsaved, and then there is no conflict
  await win.webContents.insertText('mine only ');
  fs.appendFileSync(path.join(root, 'Self test', 'third.md'), 'from another program\n');
  await js(until("document.querySelector('.nv-strip[data-kind=conflict]')"));
  const draft = await js(`(async () => {
    const { vault } = window.notepelago;
    for (let i = 0; i < 60; i += 1) {
      const [last] = (await vault.history('Self test/third.md')).versions;
      const { content } = await vault.readVersion('Self test/third.md', last.id);
      if (content.includes('mine only')) return true;
      await new Promise((r) => { setTimeout(r, 200); });
    }
    return false;
  })()`);
  check('text in a conflict is copied to file recovery', () => {
    assert.equal(draft, true);
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'Self test', 'third.md'), 'utf8'), /mine only/);
  });
  await js(`${button('Keep mine')}.click()`);
  await js(until("!document.querySelector('.nv-strip[data-kind=conflict]')"));
  await js("import('/js/notes/index.js').then((m) => m.openWorkspace({})).then((w) => w.tabs.close()).then(() => true)");
  check('one click keeps your text', () => assert.match(fs.readFileSync(path.join(root, 'Self test', 'third.md'), 'utf8'), /mine only/));
  const empty = await js(`Boolean(${button('New note')})`);
  check('closing the last tab leaves the empty page', () => assert.equal(empty, true));
  const found = await js("window.notepelago.vault.find('MINE only')");
  check('words in a note are found', () => assert.deepEqual(found.results.map((x) => x.path), ['Self test/third.md']));

  const trashed = await js("window.notepelago.vault.trash('Self test/second.md')");
  check('deleting goes through the recycle bin', () => {
    assert.equal(trashed.ok, true);
    assert.equal(fs.existsSync(path.join(root, 'Self test', 'second.md')), false);
  });
  const lost = await js('window.notepelago.vault.lost()');
  check('a deleted note is listed in file recovery', () => assert.ok(lost.files.some((f) => f.path === 'Self test/second.md')));
  const free = await guard.ask('close');
  check('the window may close when everything is saved', () => assert.equal(free, true));
}

async function welcomeTests({ win }, check) {
  const js = (code) => win.webContents.executeJavaScript(code, true);
  await js(until(button('Try it with sample notes')));
  check('the first launch asks for a folder', () => {});
  await js("(() => { const s = document.querySelector('select'); s.value = 'tr'; s.dispatchEvent(new Event('change')); })()");
  await js(until(button('Örnek notlarla dene')));
  check('the welcome page changes language', () => {});
  await js("(() => { const s = document.querySelector('select'); s.value = 'en'; s.dispatchEvent(new Event('change')); })()");
  await js(until(button('Try it with sample notes')));
  js(`${button('Try it with sample notes')}.click()`).catch(() => {});
  for (let i = 0; i < 200 && !win.webContents.getURL().endsWith('/index.html'); i += 1) await wait(100);
  await js(until(MAP_READY));
  const pages = await js("fetch('/data/graph.json').then((r) => r.json()).then((g) => g.pages.length)");
  check('the sample notes open as a map', () => assert.ok(pages > 50, `${pages} notes`));
}

async function run(ctx) {
  let failed = 0;
  const check = (name, fn) => {
    try {
      fn();
      console.log(`ok   ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${err.message.replaceAll('\n', '\n     ')}`);
    }
  };
  try {
    if (ctx.root && !fs.existsSync(path.join(ctx.root, MARKER))) throw new Error(`refused: no ${MARKER} in the open folder`);
    if (!ctx.root && !process.env.NOTEPELAGO_USERDATA) throw new Error('refused: needs a separate profile');
    await (ctx.root ? folderTests : welcomeTests)(ctx, check);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${err.message}`);
  }
  console.log(`self test finished, ${failed} failed`);
  app.exit(failed ? 1 : 0);
}

module.exports = { run };
