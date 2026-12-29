'use strict';
// app://notepelago/ : the interface, the graph of the open folder and the pictures inside notes.
const fs = require('node:fs');
const path = require('node:path');

const HOST = 'notepelago';
const ORIGIN = `app://${HOST}`;
const PAGES = ['/index.html', '/welcome.html'];
const PUBLIC = /^\/(?:js|css|vendor|assets)\//;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

// CodeMirror and the panels set inline styles, hence 'unsafe-inline' for styles only.
const APP_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "media-src 'self' blob:",
  "font-src 'self'", "connect-src 'self'", "worker-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
/** Files from the notes folder can be shown but never run anything, even when opened as a page. */
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

const parse = (url) => { try { return new URL(url); } catch { return null; } };

/** One of the app's own pages: the only addresses that may be opened in the window or call the main process. */
function isAppPage(url) {
  const u = parse(url);
  return Boolean(u) && u.protocol === 'app:' && u.host === HOST && (u.pathname === '/' || PAGES.includes(u.pathname));
}

function createHandler({ root, session, log }) {
  const realRoot = fs.realpathSync(root);

  function respond(status, body = null, type = 'text/plain; charset=utf-8', csp = APP_CSP) {
    return new Response(body ?? String(status), {
      status,
      headers: { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp },
    });
  }

  async function answer(url) {
    if (url.host !== HOST) return respond(403);
    const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const now = session();
    if (rel === '/data/graph.json') {
      const body = now && await fs.promises.readFile(now.graph).catch(() => null);
      return body ? respond(200, body, MIME['.json']) : respond(404);
    }
    if (rel.startsWith('/vault/')) {
      const r = now ? await now.vault.mediaPath(rel.slice('/vault/'.length)) : { ok: false, code: 'not-found' };
      if (!r.ok) return respond(r.code === 'not-found' ? 404 : 403, null, undefined, FILE_CSP);
      return respond(200, await fs.promises.readFile(r.abs), MIME[`.${r.ext}`] || 'application/octet-stream', FILE_CSP);
    }
    // Checked after ".." and "\\" have been worked out: an encoded one reaches this point.
    const file = path.resolve(root, `.${rel}`);
    const plain = `/${path.relative(root, file).replaceAll(path.sep, '/')}`;
    if (!PAGES.includes(plain) && !PUBLIC.test(plain)) return respond(404);
    if (!file.startsWith(root + path.sep)) return respond(403);
    const real = await fs.promises.realpath(file).catch(() => null);
    if (!real) return respond(404);
    if (!real.startsWith(realRoot + path.sep)) return respond(403);
    return respond(200, await fs.promises.readFile(real), MIME[path.extname(real).toLowerCase()] || 'application/octet-stream');
  }

  return async (request) => {
    try {
      const res = await answer(new URL(request.url));
      if (res.status !== 200) log(`${res.status} ${request.url}`);
      return res;
    } catch (err) {
      console.warn('[notepelago] protocol error:', err.message);
      return respond(500);
    }
  };
}

module.exports = { HOST, ORIGIN, isAppPage, createHandler, APP_CSP };
