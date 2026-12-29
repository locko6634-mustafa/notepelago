// Core helpers: event emitter, yielding the main thread, path handling, fuzzy matching.
import { fold } from '../../ui/format.js';
import { t } from '../../i18n/index.js';

export { fold };

/** Small event emitter; on() returns the unsubscribe function. */
export function createEmitter() {
  const map = new Map();
  return {
    on(type, fn) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
      return () => map.get(type)?.delete(fn);
    },
    emit(type, payload) {
      for (const fn of [...(map.get(type) || [])]) {
        try {
          fn(payload);
        } catch (err) {
          console.error(err);
        }
      }
    },
    clear() {
      map.clear();
    },
  };
}

let channel = null;
const waiting = [];
function getChannel() {
  if (!channel && typeof MessageChannel === 'function') {
    channel = new MessageChannel();
    channel.port1.onmessage = () => {
      const fn = waiting.shift();
      if (fn) fn();
    };
  }
  return channel;
}

/** Yields the main thread briefly so that input events get through. */
export function yieldToMain() {
  if (globalThis.scheduler && typeof globalThis.scheduler.yield === 'function') return globalThis.scheduler.yield();
  const ch = getChannel();
  if (!ch) return new Promise((r) => setTimeout(r, 0));
  return new Promise((resolve) => {
    waiting.push(resolve);
    ch.port2.postMessage(0);
  });
}

/** For long loops: yields the main thread every `budget` ms. */
export function createBudget(budget = 8) {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < budget) return;
    await yieldToMain();
    start = performance.now();
  };
}

export const dirname = (p) => {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
};
export const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
export const extname = (p) => {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
};
export const stripMd = (p) => p.replace(/\.md$/i, '');
export const noteName = (p) => stripMd(basename(p));
export const joinPath = (dir, name) => (dir ? `${dir}/${name}` : name);
export const isMd = (p) => /\.md$/i.test(p);
export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);

/** Removes characters that are not allowed in file names. */
export function safeName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120);
}

/** Simple glob: `**` matches anything, `*` stays within one path segment. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i += 1;
        if (glob[i + 1] === '/') i += 1;
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * Fuzzy match. Returns a score (higher is better) or -1.
 * Consecutive letters and word starts score extra.
 * @param {string} q folded query
 * @param {string} text folded text
 */
export function fuzzyScore(q, text) {
  if (!q) return 0;
  const direct = text.indexOf(q);
  if (direct !== -1) {
    const wordStart = direct === 0 || /[\s/_\-.]/.test(text[direct - 1]);
    return 1000 - direct + (wordStart ? 300 : 0) - text.length * 0.5;
  }
  let score = 0;
  let ti = 0;
  let run = 0;
  for (let qi = 0; qi < q.length; qi += 1) {
    const ch = q[qi];
    if (ch === ' ') {
      run = 0;
      continue;
    }
    const found = text.indexOf(ch, ti);
    if (found === -1) return -1;
    if (found === ti && qi > 0) {
      run += 1;
      score += 6 + run * 2;
    } else {
      run = 0;
      score += 1;
    }
    if (found === 0 || /[\s/_\-.]/.test(text[found - 1])) score += 8;
    ti = found + 1;
  }
  return score - text.length * 0.2;
}

/** Positions of the matched characters, for highlighting. */
export function fuzzyPositions(q, text) {
  const out = [];
  const direct = text.indexOf(q);
  if (q && direct !== -1) {
    for (let i = 0; i < q.length; i += 1) out.push(direct + i);
    return out;
  }
  let ti = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = text.indexOf(ch, ti);
    if (found === -1) return [];
    out.push(found);
    ti = found + 1;
  }
  return out;
}

/** Unwraps a result: throws an Error with err.code when it is not ok. */
export function unwrap(res) {
  if (res && res.ok === false) {
    const err = new Error(res.message || res.code || 'Unknown error');
    err.code = res.code;
    err.result = res;
    throw err;
  }
  return res || {};
}

export const ERROR_TEXT = {
  conflict: t('The file has changed in the meantime.'),
  exists: t('A file or folder with this name already exists.'),
  'not-found': t('The file was not found.'),
  forbidden: t('This path is not accessible.'),
  'read-only': t('This file is read only.'),
  invalid: t('The name or path is not valid.'),
  io: t('The disk operation failed.'),
  timeout: t('This took too long and was stopped.'),
};

/** Sentence for the user. The raw message is for the console only. */
export const errorText = (err) => (Object.hasOwn(ERROR_TEXT, err?.code ?? '') ? ERROR_TEXT[err.code] : t('Something went wrong.'));

/** Date tokens: YYYY, MM, DD, HH, mm, ss. */
export function formatDate(date, fmt = 'YYYY-MM-DD') {
  const pad = (n) => String(n).padStart(2, '0');
  return fmt.replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => ({
    YYYY: String(date.getFullYear()),
    MM: pad(date.getMonth() + 1),
    DD: pad(date.getDate()),
    HH: pad(date.getHours()),
    mm: pad(date.getMinutes()),
    ss: pad(date.getSeconds()),
  })[token]);
}

/** Debounced call with cancel() and flush(). */
export function debounce(fn, ms) {
  let t = 0;
  let lastArgs = null;
  const run = () => {
    t = 0;
    const args = lastArgs;
    lastArgs = null;
    return fn(...(args || []));
  };
  const d = (...args) => {
    lastArgs = args;
    clearTimeout(t);
    t = setTimeout(run, ms);
  };
  d.cancel = () => {
    clearTimeout(t);
    t = 0;
    lastArgs = null;
  };
  d.flush = () => {
    if (!t) return undefined;
    clearTimeout(t);
    return run();
  };
  return d;
}
