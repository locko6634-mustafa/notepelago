// Reading view: markdown-it + DOMPurify. Note text is untrusted: HTML enters the DOM only through
// DOMPurify, everything else is written with textContent.
//
// export function renderMarkdown(target, source, ctx, opts) → { destroy() }
//   opts: { path, onTaskToggle(line, checked), onNavigate(target, info), onTag(tag), depth }
//   line values are 0 based lines of the source, frontmatter included.

import { t as tr, locale } from '../../i18n/index.js';
import { errorText } from '../core/util.js';
import { MarkdownIt, DOMPurify } from '../../../vendor/md.js';
import {
  decodeContent, parseFrontmatter, extractFootnotes, parseWikilinkInner, sectionByHeading, blockById, normHeading,
} from '../editor/text.js';

const MAX_DEPTH = 3; // nesting limit of embeds and previews
const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
const MEDIA_EXT = /\.(mp3|wav|ogg|m4a|flac|webm|mp4|pdf)$/i;
const SAFE_SCHEME = /^(https?:|mailto:)/i;
const BAD_SCHEME = /^\s*(javascript|vbscript|data|file):/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

ensureCss();

function ensureCss() {
  if (typeof document === 'undefined' || document.querySelector('link[data-css="reading"]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = new URL('../../../css/notes/reading.css', import.meta.url).href;
  l.dataset.css = 'reading';
  document.head.appendChild(l);
}

// ---------------------------------------------------------------- markdown-it

let md = null;
function getMd() {
  if (md) return md;
  md = new MarkdownIt({ html: true, linkify: true, breaks: true, typographer: false });
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
  md.inline.ruler.before('link', 'wikilink', wikilinkRule);
  md.inline.ruler.before('link', 'footnote_ref', footnoteRefRule);
  md.inline.ruler.before('emphasis', 'mark', markRule);
  md.inline.ruler.push('hashtag', tagRule);
  md.core.ruler.push('note_attrs', attrsRule);

  const r = md.renderer.rules;
  r.wikilink = renderWikilink;
  r.wikiembed = renderEmbed;
  r.footnote_ref = (t, i, _o, env) => `<sup class="fn-ref"><a href="#"${holdData(env, { fn: t[i].meta.id })}>${t[i].meta.n}</a></sup>`;
  r.hashtag = (t, i, _o, env) => `<a href="#" class="tag"${holdData(env, { tag: t[i].meta.tag })}>#${safeText(t[i].meta.tag)}</a>`;
  const imgDefault = r.image;
  r.image = (tokens, idx, options, env, self) => {
    const t = tokens[idx];
    const src = t.attrGet('src') || '';
    if (!isRemote(src) && !/^data:image\//i.test(src)) {
      // path inside the folder: the browser must not load it as a relative URL, fileUrl resolves it later
      t.attrs = t.attrs.filter(([k]) => k !== 'src');
      t.attrSet('data-vault-src', src);
    }
    return imgDefault(tokens, idx, options, env, self);
  };
  return md;
}

function wikilinkRule(state, silent) {
  const src = state.src;
  let pos = state.pos;
  let embed = false;
  if (src.charCodeAt(pos) === 0x21) {
    if (src.charCodeAt(pos + 1) !== 0x5b || src.charCodeAt(pos + 2) !== 0x5b) return false;
    embed = true;
    pos++;
  } else if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false;
  const end = src.indexOf(']]', pos + 2);
  if (end < 0 || end + 2 > state.posMax) return false;
  const inner = src.slice(pos + 2, end).replace(/\\\|/g, '|');
  if (!inner.trim() || /[\[\]\n]/.test(inner)) return false;
  if (!silent) {
    const t = state.push(embed ? 'wikiembed' : 'wikilink', '', 0);
    t.meta = { ...parseWikilinkInner(inner), raw: inner };
  }
  state.pos = end + 2;
  return true;
}

function footnoteRefRule(state, silent) {
  const src = state.src;
  const pos = state.pos;
  if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5e) return false;
  const end = src.indexOf(']', pos + 2);
  if (end < 0 || end >= state.posMax) return false;
  const id = src.slice(pos + 2, end);
  const fn = state.env?.footnotes;
  if (!id || /\s/.test(id) || !fn?.defs.has(id)) return false;
  if (!silent) {
    let n = fn.order.indexOf(id);
    if (n < 0) n = fn.order.push(id) - 1;
    const t = state.push('footnote_ref', '', 0);
    t.meta = { id, n: n + 1 };
  }
  state.pos = end + 1;
  return true;
}

function markRule(state, silent) {
  const src = state.src;
  const start = state.pos;
  if (src.charCodeAt(start) !== 0x3d || src.charCodeAt(start + 1) !== 0x3d) return false;
  const c = src.charCodeAt(start + 2);
  if (c === 0x20 || c === 0x3d || Number.isNaN(c)) return false;
  const end = src.indexOf('==', start + 2);
  if (end < 0 || end + 2 > state.posMax || src.charCodeAt(end - 1) === 0x20) return false;
  if (!silent) {
    const oldMax = state.posMax;
    state.push('mark_open', 'mark', 1);
    state.pos = start + 2;
    state.posMax = end;
    state.md.inline.tokenize(state);
    state.push('mark_close', 'mark', -1);
    state.posMax = oldMax;
  }
  state.pos = end + 2;
  return true;
}

const TAG_RE = /^#([\p{L}\p{N}_\/-]+)/u;
function tagRule(state, silent) {
  const src = state.src;
  const pos = state.pos;
  if (src.charCodeAt(pos) !== 0x23) return false;
  if (pos > 0 && !/[\s(\[,;]/.test(src[pos - 1])) return false;
  const m = TAG_RE.exec(src.slice(pos, Math.min(state.posMax, pos + 200)));
  if (!m || /^[\d/_-]+$/.test(m[1])) return false;
  if (!silent) state.push('hashtag', '', 0).meta = { tag: m[1] };
  state.pos += m[0].length;
  return true;
}

/** data-line (source line), task boxes and heading ids. */
function attrsRule(state) {
  const off = state.env?.lineOffset ?? 0;
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.map && t.nesting >= 0 && t.type !== 'inline') t.attrSet('data-line', String(t.map[0] + off));
    if (t.type === 'heading_open' && tokens[i + 1]?.type === 'inline') {
      t.attrSet('data-heading', normHeading(tokens[i + 1].content));
    }
    if (t.type === 'inline' && tokens[i - 1]?.type === 'paragraph_open' && tokens[i - 2]?.type === 'list_item_open') {
      const first = t.children?.[0];
      const m = first?.type === 'text' ? /^\[([ xX\-/])\](?=\s|$)\s?/.exec(first.content) : null;
      if (!m) continue;
      first.content = first.content.slice(m[0].length);
      const li = tokens[i - 2];
      const line = (li.map?.[0] ?? 0) + off;
      const checked = m[1] !== ' ';
      li.attrJoin('class', 'task-item' + (checked ? ' is-done' : ''));
      li.attrSet('data-task', m[1]);
      const cb = new state.Token('html_inline', '', 0);
      cb.content = `<input type="checkbox" class="task-cb" data-task-line="${line}"${checked ? ' checked' : ''}>`;
      t.children.unshift(cb);
    }
  }
}

function renderWikilink(tokens, idx, _o, env) {
  const m = tokens[idx].meta;
  const path = m.target ? safeResolve(env.ctx, m.target, env.path) : env.path;
  let label = m.alias;
  if (!label) {
    const base = m.target ? m.target.split('/').pop() : '';
    const sub = m.heading || (m.blockId ? '^' + m.blockId : '');
    label = base && sub ? `${base} > ${sub}` : base || sub;
  }
  const cls = 'wl' + (path ? '' : ' is-unresolved');
  return `<a href="#" class="${cls}"${holdData(env, linkData(m, path))}>${safeText(label)}</a>`;
}

function renderEmbed(tokens, idx, _o, env) {
  const m = tokens[idx].meta;
  if (IMG_EXT.test(m.target)) {
    const size = /^(\d+)(?:x(\d+))?$/.exec(m.alias || '');
    const data = { vaultSrc: m.target, w: size?.[1], h: size?.[2], alt: size ? m.target : m.alias || m.target };
    return `<span class="embed-img"${holdData(env, data)}></span>`;
  }
  if (MEDIA_EXT.test(m.target)) {
    const data = linkData(m, safeResolve(env.ctx, m.target, env.path));
    return `<a href="#" class="wl embed-file"${holdData(env, data)}>${safeText(m.target.split('/').pop())}</a>`;
  }
  const path = m.target ? safeResolve(env.ctx, m.target, env.path) : env.path;
  return `<span class="embed-note${path ? '' : ' is-unresolved'}"${holdData(env, linkData(m, path))}></span>`;
}

const linkData = (m, path) => ({ wlTarget: m.target ?? '', wlHeading: m.heading, wlBlock: m.blockId, wlPath: path });

/**
  * Values from the note are never written into attribute text: they wait in env.held and the HTML
  * only carries their index. releaseData puts them into the dataset after sanitising.
 */
function holdData(env, data) {
  return ` data-held="${env.held.push(data) - 1}"`;
}

function releaseData(root, held) {
  for (const el of root.querySelectorAll('[data-held]')) {
    const data = held[Number(el.dataset.held)];
    delete el.dataset.held;
    for (const [key, value] of Object.entries(data || {})) {
      if (value || value === '') el.dataset[key] = value;
    }
  }
}

function safeResolve(ctx, target, from) {
  try {
    return ctx?.resolveLink?.(target, from) || null;
  } catch {
    return null;
  }
}

/** Escapes text and double quoted attribute values. Single quotes are not escaped. */
function safeText(value) {
  return getMd().utils.escapeHtml(String(value ?? ''));
}

// ---------------------------------------------------------------- sanitising

/** Classes the renderer itself writes. Any other class in a note could borrow the look or the event handling of the app. */
const OWN_CLASSES = new Set(['wl', 'is-unresolved', 'tag', 'fn-ref', 'fn-back', 'footnotes', 'embed-img', 'embed-file', 'embed-note', 'task-item', 'is-done', 'task-cb']);
/** SVG attributes that may load a file through CSS url(). */
const PAINT_ATTRS = ['fill', 'stroke', 'filter', 'mask', 'clip-path', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'cursor'];
const LOCAL_PAINT = /^\s*url\(\s*["']?#[\w-]+["']?\s*\)\s*$/i;

/** URL as the browser reads it: control characters and spaces around the scheme do not count. */
const cleanUrl = (value) => String(value ?? '').replace(/[\u0000-\u0020]+/g, '');
/** http(s), ftp and protocol relative URLs, including the `https:host` and `/\host` spellings. */
const isRemote = (value) => /^(?:https?:|ftps?:|[\\/]{2})/i.test(cleanUrl(value));

/**
 * Runs on every element DOMPurify keeps. Afterwards nothing in the note loads a file by itself and
 * only <a href> can lead anywhere (its clicks go through handleClick).
 */
export function scrubNode(node) {
  const name = node.tagName.toUpperCase();
  const cls = node.getAttribute('class');
  if (cls != null) {
    const kept = cls.split(/\s+/).filter((c) => OWN_CLASSES.has(c) || /^language-[\w+#.-]+$/.test(c));
    if (kept.length) node.setAttribute('class', kept.join(' '));
    else node.removeAttribute('class');
  }
  for (const attr of ['src', 'poster', 'data', 'background', 'xlink:href', 'href']) {
    const v = node.getAttribute(attr);
    if (v == null || (name === 'A' && attr === 'href')) continue;
    const isLink = attr === 'href' || attr === 'xlink:href';
    if (isLink ? v.startsWith('#') || (name === 'IMAGE' && /^data:image\//i.test(v)) : /^data:(image|audio|video)\//i.test(v)) continue;
    node.removeAttribute(attr);
    if (isRemote(v)) {
      if (attr === 'src' || attr === 'poster') node.setAttribute('data-remote-src', v.trim());
    } else if (name === 'IMG' && attr === 'src' && !BAD_SCHEME.test(cleanUrl(v))) {
      node.setAttribute('data-vault-src', v);
    }
  }
  for (const attr of PAINT_ATTRS) {
    const v = node.getAttribute(attr);
    if (v != null && /url|image|src|\\/i.test(v) && !LOCAL_PAINT.test(v)) node.removeAttribute(attr);
  }
  if (name === 'IMG') node.setAttribute('loading', 'lazy');
  if (name === 'A') {
    node.removeAttribute('target');
    const href = cleanUrl(node.getAttribute('href'));
    if (ANY_SCHEME.test(href) && !SAFE_SCHEME.test(href)) node.removeAttribute('href');
  }
  if (name === 'INPUT') {
    // task boxes only: no text or password fields inside a note
    node.setAttribute('type', 'checkbox');
    if (node.getAttribute('class') !== 'task-cb') node.setAttribute('disabled', '');
  }
}

let purifyActive = false;
let hookInstalled = false;
function sanitize(html) {
  if (!hookInstalled) {
    hookInstalled = true;
    // The hook is global to DOMPurify; it only acts during calls from this module.
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (purifyActive) scrubNode(node);
    });
  }
  purifyActive = true;
  try {
    return DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'frame', 'frameset', 'textarea', 'select', 'button', 'dialog', 'map', 'area'],
      FORBID_ATTR: ['style', 'srcset', 'formaction', 'action', 'ping', 'usemap', 'popover', 'popovertarget', 'popovertargetaction'],
      ALLOW_DATA_ATTR: true,
    });
  } finally {
    purifyActive = false;
  }
}

// ---------------------------------------------------------------- render

/**
  * Turns the note into unsanitised HTML text; it reaches the DOM only through sanitize (tested in escape.test.mjs).
  * held: attribute values, matched by their data-held index.
 */
export function buildHtml(source, { ctx = null, path = null, lineOffset = 0 } = {}) {
  const { text, defs } = extractFootnotes(source);
  const env = { ctx, path, lineOffset, footnotes: { defs, order: [] }, held: [] };
  const m = getMd();
  let html = m.render(text, env);
  if (env.footnotes.order.length) {
    let list = '';
    for (let i = 0; i < env.footnotes.order.length; i++) {
      const id = env.footnotes.order[i];
      const note = m.renderInline(defs.get(id).text, env);
      list += `<li${holdData(env, { fnDef: id })}>${note} <a href="#" class="fn-back"${holdData(env, { fnRef: id })} aria-label="${safeText(tr('Back to the text'))}">↩</a></li>`;
    }
    html += `<section class="footnotes"><hr><ol>${list}</ol></section>`;
  }
  return { html, held: env.held };
}

const states = new WeakMap(); // target → state (listeners are attached once)

/**
  * Draws source into target. Can be called again for the same target: the old content and nested
  * embeds are cleaned up. Returns { destroy() }, which removes listeners and nested embeds.
 */
export function renderMarkdown(target, source, ctx, opts = {}) {
  let st = states.get(target);
  if (!st) {
    st = createState(target);
    states.set(target, st);
  }
  st.ctx = ctx;
  st.opts = opts;
  st.cleanupChildren();

  const depth = opts.depth ?? 0;
  const { text } = decodeContent(source);
  const fm = parseFrontmatter(text);
  const lines = text.split('\n');
  const lineOffset = fm ? fm.endLine + 1 : 0;
  const body = fm ? lines.slice(lineOffset).join('\n') : text;
  const { html, held } = buildHtml(body, { ctx, path: opts.path, lineOffset });

  const frag = sanitize(html);
  releaseData(frag, held);
  const nodes = [];
  if (fm && !opts.hideProperties) nodes.push(buildProperties(fm, ctx, opts.path));
  target.classList.add('md-reading');
  target.replaceChildren(...nodes, frag);

  enhanceCallouts(target);
  blockRemote(target);
  resolveImages(target, ctx, opts.path, st);
  setupEmbeds(target, st, depth);
  // task boxes are disabled without a handler and inside embeds and previews
  for (const cb of target.querySelectorAll('input.task-cb')) {
    if (!opts.onTaskToggle) cb.disabled = true;
    const own = [...cb.parentNode.childNodes].filter((node) => node.nodeName !== 'UL' && node.nodeName !== 'OL');
    cb.setAttribute('aria-label', own.map((node) => node.textContent).join('').trim().slice(0, 200) || tr('Task'));
  }
  for (const a of target.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (/^(https?:)?\/\//i.test(href)) a.classList.add('ext');
  }
  st.alive = true;
  return st.handle;
}

function createState(target) {
  const st = {
    target,
    ctx: null,
    opts: {},
    children: [],
    observer: null,
    alive: true,
    hoverTimer: 0,
    cleanupChildren() {
      for (const h of st.children.splice(0)) h.destroy();
      st.observer?.disconnect();
      st.observer = null;
      st.gen = (st.gen ?? 0) + 1; // pending async work must not write into a new drawing
    },
    handle: null,
  };
  const onClick = (e) => handleClick(e, st);
  // a middle click would otherwise open the raw link in a new window
  const onAuxClick = (e) => {
    if (e.button === 1) handleClick(e, st);
  };
  const onChange = (e) => {
    const cb = e.target.closest?.('input.task-cb');
    // boxes inside embedded content are not lines of this document
    if (!cb || cb.closest('.md-reading') !== target) return;
    const line = Number(cb.dataset.taskLine);
    cb.closest('li')?.classList.toggle('is-done', cb.checked);
    st.opts.onTaskToggle?.(line, cb.checked);
  };
  const onOver = (e) => handleHover(e, st);
  const onOut = (e) => {
    const a = e.target.closest?.('a.wl');
    if (a && !a.contains(e.relatedTarget)) {
      clearTimeout(st.hoverTimer);
      popover.scheduleHide();
    }
  };
  target.addEventListener('click', onClick);
  target.addEventListener('auxclick', onAuxClick);
  target.addEventListener('change', onChange);
  target.addEventListener('mouseover', onOver);
  target.addEventListener('mouseout', onOut);
  st.handle = {
    root: target,
    destroy() {
      if (!st.alive && !states.has(target)) return;
      st.alive = false;
      clearTimeout(st.hoverTimer);
      st.cleanupChildren();
      target.removeEventListener('click', onClick);
      target.removeEventListener('auxclick', onAuxClick);
      target.removeEventListener('change', onChange);
      target.removeEventListener('mouseover', onOver);
      target.removeEventListener('mouseout', onOut);
      if (popover.owner === st) popover.hide(true);
      states.delete(target);
    },
  };
  return st;
}

// ---------------------------------------------------------------- clicks

function handleClick(e, st) {
  const el = e.target;
  if (!(el instanceof Element)) return;
  // a nested embed handles its own clicks
  const ownerRoot = el.closest('.md-reading');
  if (ownerRoot !== st.target) return;

  const fnRef = el.closest('a[data-fn]');
  if (fnRef) {
    e.preventDefault();
    st.target.querySelector(`li[data-fn-def="${cssEsc(fnRef.dataset.fn)}"]`)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const fnBack = el.closest('a[data-fn-ref]');
  if (fnBack) {
    e.preventDefault();
    st.target.querySelector(`a[data-fn="${cssEsc(fnBack.dataset.fnRef)}"]`)?.scrollIntoView({ block: 'center' });
    return;
  }
  const tag = el.closest('a.tag');
  if (tag) {
    e.preventDefault();
    const name = tag.dataset.tag;
    if (st.opts.onTag) st.opts.onTag(name);
    else st.ctx?.searchTag?.(name);
    return;
  }
  const wl = el.closest('a.wl, .embed-title');
  if (wl) {
    e.preventDefault();
    navigate(st, {
      target: wl.dataset.wlTarget ?? '',
      heading: wl.dataset.wlHeading || null,
      blockId: wl.dataset.wlBlock || null,
      path: wl.dataset.wlPath || null,
      newTab: e.ctrlKey || e.metaKey || e.button === 1,
    });
    return;
  }
  const a = el.closest('a');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href');
  if (!href || href === '#' || BAD_SCHEME.test(href)) return;
  if (href.startsWith('#')) {
    const h = normHeading(decodeURIComponent(href.slice(1)).replace(/-/g, ' '));
    navigate(st, { target: '', heading: h, path: st.opts.path, newTab: false });
    return;
  }
  if (SAFE_SCHEME.test(href)) {
    window.notepelago?.openExternal?.(href);
    return;
  }
  if (ANY_SCHEME.test(cleanUrl(href))) return; // unknown scheme: do nothing
  // relative Markdown link inside the folder
  let target;
  try {
    target = decodeURIComponent(href);
  } catch {
    target = href;
  }
  const [file, heading] = target.split('#');
  const resolved = safeResolve(st.ctx, file.replace(/\.md$/i, ''), st.opts.path) || safeResolve(st.ctx, file, st.opts.path);
  navigate(st, { target: file, heading: heading || null, path: resolved, newTab: e.ctrlKey || e.metaKey });
}

function navigate(st, info) {
  clearTimeout(st.hoverTimer);
  popover.hide(true);
  if (st.opts.onNavigate) {
    st.opts.onNavigate(info.target, info);
    return;
  }
  const ctx = st.ctx;
  if (!info.target && info.heading) {
    const h = st.target.querySelector(`[data-heading="${cssEsc(normHeading(info.heading))}"]`);
    h?.scrollIntoView({ block: 'start' });
    return;
  }
  ctx?.openNote?.(info.path || info.target, {
    newTab: info.newTab,
    heading: info.heading || undefined,
    createIfMissing: !info.path,
  });
}

function cssEsc(s) {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&');
}

// ---------------------------------------------------------------- properties box

function buildProperties(fm, ctx, fromPath) {
  const box = document.createElement('details');
  box.className = 'md-props';
  box.open = true;
  const sum = document.createElement('summary');
  sum.textContent = tr('Properties');
  box.appendChild(sum);
  if (!fm.data || typeof fm.data !== 'object') {
    const pre = document.createElement('pre');
    pre.className = 'md-props-raw';
    pre.textContent = fm.raw;
    box.appendChild(pre);
    return box;
  }
  const keys = Object.keys(fm.data);
  if (!keys.length) {
    const p = document.createElement('div');
    p.className = 'md-props-empty';
    p.textContent = tr('No properties');
    box.appendChild(p);
    return box;
  }
  const dl = document.createElement('dl');
  for (const k of keys) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    appendValue(dd, fm.data[k], k, ctx, fromPath);
    dl.append(dt, dd);
  }
  box.appendChild(dl);
  return box;
}

function appendValue(dd, v, key, ctx, fromPath) {
  if (Array.isArray(v)) {
    if (!v.length) dd.classList.add('is-empty');
    for (const x of v) {
      const chip = document.createElement('span');
      chip.className = 'md-chip';
      appendValue(chip, x, key, ctx, fromPath);
      dd.appendChild(chip);
    }
    return;
  }
  if (v === null || v === undefined || v === '') {
    dd.classList.add('is-empty');
    dd.textContent = '—';
    return;
  }
  if (typeof v === 'object') {
    const code = document.createElement('code');
    code.textContent = JSON.stringify(v);
    dd.appendChild(code);
    return;
  }
  if (typeof v === 'boolean') {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = v;
    cb.disabled = true;
    dd.appendChild(cb);
    return;
  }
  const s = String(v);
  const wl = /^\[\[([^\]]+)\]\]$/.exec(s.trim());
  if (wl) {
    const m = parseWikilinkInner(wl[1]);
    const path = safeResolve(ctx, m.target, fromPath);
    const a = document.createElement('a');
    a.href = '#';
    a.className = 'wl' + (path ? '' : ' is-unresolved');
    a.dataset.wlTarget = m.target;
    if (m.heading) a.dataset.wlHeading = m.heading;
    if (path) a.dataset.wlPath = path;
    a.textContent = m.alias || m.target;
    dd.appendChild(a);
    return;
  }
  if (/^(tags?|etiketler?)$/i.test(key)) { // "etiket" is Turkish for tag
    const a = document.createElement('a');
    a.href = '#';
    a.className = 'tag';
    a.dataset.tag = s.replace(/^#/, '');
    a.textContent = '#' + a.dataset.tag;
    dd.appendChild(a);
    return;
  }
  if (/^https?:\/\/\S+$/.test(s)) {
    const a = document.createElement('a');
    a.href = s;
    a.className = 'ext';
    a.textContent = s;
    dd.appendChild(a);
    return;
  }
  dd.appendChild(document.createTextNode(s));
}

// ---------------------------------------------------------------- callout

const CALLOUT_RE = /^\s*\[!([\w-]+)\]([+-]?)[ \t]*/;
const CALLOUT_ALIAS = {
  summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success', done: 'success',
  help: 'question', faq: 'question', caution: 'warning', attention: 'warning', fail: 'failure', missing: 'failure',
  error: 'danger', cite: 'quote',
};

function enhanceCallouts(root) {
  for (const bq of root.querySelectorAll('blockquote')) {
    if (bq.closest('.callout') === bq) continue;
    const p = bq.firstElementChild;
    if (!p || p.tagName !== 'P') continue;
    const first = p.firstChild;
    if (!first || first.nodeType !== 3) continue;
    const m = CALLOUT_RE.exec(first.nodeValue);
    if (!m) continue;
    const rawType = m[1].toLowerCase();
    const type = CALLOUT_ALIAS[rawType] || rawType;
    first.nodeValue = first.nodeValue.slice(m[0].length);
    // the title runs up to the first <br> or line end
    const title = document.createElement('span');
    title.className = 'callout-title-text';
    while (p.firstChild) {
      const n = p.firstChild;
      if (n.nodeName === 'BR') {
        n.remove();
        break;
      }
      if (n.nodeType === 3 && n.nodeValue.includes('\n')) {
        const i = n.nodeValue.indexOf('\n');
        title.appendChild(document.createTextNode(n.nodeValue.slice(0, i)));
        n.nodeValue = n.nodeValue.slice(i + 1);
        break;
      }
      title.appendChild(n);
    }
    if (!title.textContent.trim()) title.textContent = rawType.charAt(0).toLocaleUpperCase(locale()) + rawType.slice(1);
    if (!p.textContent.trim() && !p.querySelector('img, input, .embed-img, .embed-note')) p.remove();

    const foldable = m[2] === '+' || m[2] === '-';
    const box = document.createElement(foldable ? 'details' : 'div');
    box.className = 'callout';
    box.dataset.callout = type;
    if (bq.dataset.line) box.dataset.line = bq.dataset.line;
    if (foldable && m[2] === '+') box.open = true;
    const head = document.createElement(foldable ? 'summary' : 'div');
    head.className = 'callout-title';
    const icon = document.createElement('span');
    icon.className = 'callout-icon';
    icon.setAttribute('aria-hidden', 'true');
    head.append(icon, title);
    const content = document.createElement('div');
    content.className = 'callout-content';
    while (bq.firstChild) content.appendChild(bq.firstChild);
    box.append(head);
    if (content.childNodes.length) box.append(content);
    bq.replaceWith(box);
  }
}

// ---------------------------------------------------------------- images

/** Remote images and media are replaced by a placeholder that names the host. */
function blockRemote(root) {
  for (const el of root.querySelectorAll('[data-remote-src]')) {
    let host = '';
    try {
      host = new URL(el.dataset.remoteSrc, 'ftp://x.invalid').hostname;
    } catch { /* no host to show */ }
    const span = document.createElement('span');
    span.className = 'remote-blocked';
    span.title = el.dataset.remoteSrc;
    span.textContent = host ? tr('Remote image blocked ({host})', { host }) : tr('Remote image blocked');
    el.replaceWith(span);
  }
}

function resolveImages(root, ctx, fromPath, st) {
  const gen = st.gen;
  for (const el of root.querySelectorAll('[data-vault-src]')) {
    if (el.closest('.md-reading') !== root) continue;
    const raw = el.dataset.vaultSrc;
    el.removeAttribute('data-vault-src');
    loadImage(el, raw, ctx, fromPath, () => st.gen === gen && st.alive);
  }
}

async function loadImage(el, raw, ctx, fromPath, stillValid) {
  let img = el.tagName === 'IMG' ? el : null;
  if (!img) {
    img = document.createElement('img');
    img.alt = el.dataset.alt || '';
    if (el.dataset.w) img.width = Number(el.dataset.w);
    if (el.dataset.h) img.height = Number(el.dataset.h);
    img.loading = 'lazy';
    el.appendChild(img);
  }
  let target = raw;
  try {
    target = decodeURIComponent(raw);
  } catch { /* keep as is */ }
  const path = resolveFile(ctx, target, fromPath);
  try {
    const url = path ? await ctx?.vault?.fileUrl?.(path) : null;
    if (!stillValid()) return;
    const u = typeof url === 'string' ? url : url?.url;
    if (!u || BAD_SCHEME.test(u) && !/^data:image\//i.test(u)) throw new Error('unresolved');
    img.src = u;
  } catch {
    if (!stillValid()) return;
    const span = document.createElement('span');
    span.className = 'embed-missing';
    span.textContent = tr('Not found: {name}', { name: target });
    img.replaceWith(span);
  }
}

function resolveFile(ctx, target, fromPath) {
  const file = target.replace(/^\.\//, '');
  const viaCtx = ctx?.resolveFile?.(file, fromPath) ?? safeResolve(ctx, file, fromPath);
  if (viaCtx) return viaCtx;
  if (file.startsWith('/')) return file.slice(1);
  if (fromPath && !file.includes('/')) {
    // the folder of the note comes first; fileUrl falls back to the root folder
    const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : '';
    return dir + file;
  }
  if (fromPath && (file.startsWith('../') || file.includes('/'))) {
    const parts = (fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '').split('/').filter(Boolean);
    for (const seg of file.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg && seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  }
  return file;
}

// ---------------------------------------------------------------- embedded notes (lazy)

function setupEmbeds(root, st, depth) {
  const embeds = [...root.querySelectorAll('.embed-note')].filter((e) => e.closest('.md-reading') === root);
  if (!embeds.length) return;
  for (const el of embeds) {
    const title = document.createElement('a');
    title.href = '#';
    title.className = 'embed-title wl' + (el.dataset.wlPath ? '' : ' is-unresolved');
    for (const k of ['wlTarget', 'wlHeading', 'wlBlock', 'wlPath']) if (el.dataset[k]) title.dataset[k] = el.dataset[k];
    title.textContent = (el.dataset.wlTarget || st.opts.path || '').split('/').pop() + (el.dataset.wlHeading ? ' > ' + el.dataset.wlHeading : '');
    const bodyEl = document.createElement('div');
    bodyEl.className = 'embed-body';
    el.append(title, bodyEl);
    if (!el.dataset.wlPath) {
      bodyEl.textContent = tr('Note not found.');
      bodyEl.classList.add('embed-missing');
    } else if (depth + 1 > MAX_DEPTH) {
      bodyEl.textContent = tr('Embeds are nested too deeply.');
      bodyEl.classList.add('embed-missing');
    }
  }
  let pending = embeds.filter((e) => e.dataset.wlPath && depth + 1 <= MAX_DEPTH);
  if (!pending.length) return;
  const load = (el) => loadEmbed(el, st, depth);
  if (typeof IntersectionObserver === 'undefined') {
    pending.forEach(load);
    return;
  }
  // Load what is visible now (±300 px) right away: the first IntersectionObserver callback waits for a
  // frame, and a hidden or covered window does not draw one.
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  pending = pending.filter((el) => {
    const r = el.getBoundingClientRect();
    const visible = (r.width > 0 || r.height > 0) && r.top < vh + 300 && r.bottom > -300;
    if (visible) load(el);
    return !visible;
  });
  if (!pending.length) return;
  st.observer = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        st.observer?.unobserve(en.target);
        load(en.target);
      }
    },
    { rootMargin: '300px 0px' },
  );
  pending.forEach((el) => st.observer.observe(el));
}

async function loadEmbed(el, st, depth) {
  if (el.dataset.embedLoaded) return;
  el.dataset.embedLoaded = '1';
  const gen = st.gen;
  const path = el.dataset.wlPath;
  const bodyEl = el.querySelector(':scope > .embed-body');
  const chain = st.opts.chain ?? (st.opts.path ? [st.opts.path] : []);
  if (chain.includes(path) && !el.dataset.wlHeading && !el.dataset.wlBlock) {
    bodyEl.textContent = tr('This embed contains itself and is not shown.');
    bodyEl.classList.add('embed-missing');
    return;
  }
  bodyEl.textContent = tr('Loading…');
  bodyEl.classList.add('is-loading');
  let res;
  try {
    res = await st.ctx.vault.read(path);
  } catch (err) {
    res = { ok: false, message: String(err) };
  }
  if (st.gen !== gen || !st.alive) return;
  bodyEl.classList.remove('is-loading');
  if (!res?.ok) {
    bodyEl.textContent = errorText(res);
    bodyEl.classList.add('embed-missing');
    return;
  }
  let content = decodeContent(res.content).text;
  if (el.dataset.wlHeading) {
    const sec = sectionByHeading(content, el.dataset.wlHeading);
    content = sec ? sec.text : null;
  } else if (el.dataset.wlBlock) {
    const b = blockById(content, el.dataset.wlBlock);
    content = b ? b.text : null;
  }
  if (content == null) {
    bodyEl.textContent = tr('Section not found.');
    bodyEl.classList.add('embed-missing');
    return;
  }
  bodyEl.textContent = '';
  const handle = renderMarkdown(bodyEl, content, st.ctx, {
    path,
    depth: depth + 1,
    chain: [...chain, path],
    onTag: st.opts.onTag,
    hideProperties: true,
  });
  st.children.push(handle);
}

// ---------------------------------------------------------------- preview popover

const popover = {
  el: null,
  owner: null,
  link: null,
  handle: null,
  hideTimer: 0,
  onKey: null,
  async show(st, a) {
    const path = a.dataset.wlPath;
    if (!path) return;
    if (this.link === a && this.el) return;
    this.hide(true);
    const el = document.createElement('div');
    el.className = 'md-popover';
    el.setAttribute('role', 'tooltip');
    const inner = document.createElement('div');
    inner.className = 'md-popover-inner';
    inner.textContent = tr('Loading…');
    el.appendChild(inner);
    el.addEventListener('mouseenter', () => clearTimeout(this.hideTimer));
    el.addEventListener('mouseleave', () => this.scheduleHide());
    document.body.appendChild(el);
    this.el = el;
    this.owner = st;
    this.link = a;
    this.onKey = (e) => e.key === 'Escape' && this.hide(true);
    document.addEventListener('keydown', this.onKey, true);
    this.place(a);
    let res;
    try {
      res = await st.ctx.vault.read(path);
    } catch (err) {
      res = { ok: false, message: String(err) };
    }
    if (this.el !== el) return;
    if (!res?.ok) {
      inner.textContent = errorText(res);
      return;
    }
    let content = decodeContent(res.content).text;
    const h = a.dataset.wlHeading;
    if (h) content = sectionByHeading(content, h)?.text ?? content;
    inner.textContent = '';
    this.handle = renderMarkdown(inner, content, st.ctx, {
      path,
      depth: (st.opts.depth ?? 0) + 1,
      chain: [...(st.opts.chain ?? []), st.opts.path, path].filter(Boolean),
      onNavigate: (_target, info) => navigate(st, info),
      onTag: st.opts.onTag,
      hideProperties: true,
    });
    this.place(a);
  },
  place(a) {
    if (!this.el) return;
    const r = a.getBoundingClientRect();
    const w = Math.min(460, window.innerWidth - 24);
    const left = Math.max(12, Math.min(r.left, window.innerWidth - w - 12));
    const below = window.innerHeight - r.bottom;
    this.el.style.width = w + 'px';
    this.el.style.left = left + 'px';
    if (below > 260 || below > r.top) {
      this.el.style.top = r.bottom + 6 + 'px';
      this.el.style.bottom = '';
      this.el.style.maxHeight = Math.max(160, below - 18) + 'px';
    } else {
      this.el.style.top = '';
      this.el.style.bottom = window.innerHeight - r.top + 6 + 'px';
      this.el.style.maxHeight = Math.max(160, r.top - 18) + 'px';
    }
  },
  scheduleHide() {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(true), 250);
  },
  hide() {
    clearTimeout(this.hideTimer);
    this.handle?.destroy();
    this.handle = null;
    if (this.onKey) document.removeEventListener('keydown', this.onKey, true);
    this.onKey = null;
    this.el?.remove();
    this.el = null;
    this.owner = null;
    this.link = null;
  },
};

function handleHover(e, st) {
  const a = e.target.closest?.('a.wl');
  if (!a || a.closest('.md-reading') !== st.target || !a.dataset.wlPath) return;
  if ((st.opts.depth ?? 0) >= MAX_DEPTH - 1) return;
  if (a.contains(e.relatedTarget)) return;
  clearTimeout(st.hoverTimer);
  clearTimeout(popover.hideTimer);
  st.hoverTimer = setTimeout(() => {
    if (st.alive && a.isConnected) popover.show(st, a);
  }, 450);
}
