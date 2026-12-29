// Note view: CodeMirror 6 source editor plus reading view (source / reading / split).
// export function createNoteView(container, ctx) → view
//
// Line numbers (open({line}), scrollToHeading(n), outline().line, onTaskToggle) are 0 based.

import { t, getLanguage } from '../../i18n/index.js';
import { errorText } from '../core/util.js';
import {
  S, V, C, L, SR, AC,
  markdownLanguage, highlightStyle, lineDecorations, indentFold, completionSources,
  toggleWrap, insertLink, insertDatedTask, toggleTask, openReplace, editorPhrases, foldGutterExt,
} from './cm-setup.js';
import { createDocSession } from './doc-session.js';
import {
  encodeContent, extractOutline, countWords, countChars, linkAt, setTaskAtLine, normHeading,
  detectIndentUnit, diffRange, startOffset,
} from './text.js';

const BACKUP_MS = 3000;

const External = S.Annotation.define();

ensureCss();

function ensureCss() {
  if (document.querySelector('link[data-css="editor"]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = new URL('../../../css/notes/editor.css', import.meta.url).href;
  l.dataset.css = 'editor';
  document.head.appendChild(l);
}

let readingModule = null;
function loadReading() {
  readingModule ??= import('../reading/index.js');
  return readingModule;
}

// ---------------------------------------------------------------- commands (once per ctx)

const views = new Set();
let activeView = null;
const registered = new WeakSet();

function registerCommands(ctx) {
  const reg = ctx.registerCommand;
  if (typeof reg !== 'function' || registered.has(reg)) return;
  registered.add(reg);
  const on = (fn) => () => {
    const v = activeView && views.has(activeView) ? activeView : [...views].pop();
    return v ? fn(v) : false;
  };
  const list = [
    ['editor.bold', t('Bold'), 'Ctrl+B', (v) => v._cmd(toggleWrap('**'))],
    ['editor.italic', t('Italic'), 'Ctrl+I', (v) => v._cmd(toggleWrap('*'))],
    ['editor.highlight', t('Highlight'), '', (v) => v._cmd(toggleWrap('=='))],
    ['editor.strike', t('Strikethrough'), '', (v) => v._cmd(toggleWrap('~~'))],
    ['editor.code', t('Inline code'), '', (v) => v._cmd(toggleWrap('`'))],
    ['editor.link', t('Insert link'), 'Ctrl+K', (v) => v._cmd(insertLink)],
    ['editor.toggle-task', t('Toggle task box'), 'Ctrl+Enter', (v) => v._cmd(toggleTask)],
    ['editor.dated-task', t('Add a task with a date'), '', (v) => v._cmd(insertDatedTask)],
    ['editor.find', t('Find in this note'), 'Ctrl+F', (v) => v._cmd(SR.openSearchPanel)],
    ['editor.replace', t('Find and replace'), 'Ctrl+H', (v) => v._cmd(openReplace)],
    ['editor.fold-all', t('Fold all'), '', (v) => v._cmd(L.foldAll)],
    ['editor.unfold-all', t('Unfold all'), '', (v) => v._cmd(L.unfoldAll)],
    ['editor.save', t('Save this note now'), 'Ctrl+S', (v) => v.save()],
    ['editor.mode-source', t('Source mode'), '', (v) => v.setMode('source')],
    ['editor.mode-reading', t('Reading mode'), '', (v) => v.setMode('reading')],
    ['editor.mode-split', t('Split mode'), '', (v) => v.setMode('split')],
  ];
  for (const [id, title, hint, fn] of list) {
    // No `keys`: the editor's own keymap handles the shortcuts, so they do not fire twice. `hint` is for display.
    try {
      reg({ id, title, hint, run: on(fn) });
    } catch (err) {
      console.warn('Command could not be registered:', id, err);
    }
  }
}

// ---------------------------------------------------------------- view

const MODES = ['source', 'reading', 'split'];

export function createNoteView(container, ctx) {
  // ---- DOM
  const root = document.createElement('div');
  root.className = 'nv';
  const strips = document.createElement('div');
  strips.className = 'nv-strips';
  strips.setAttribute('aria-live', 'polite');
  const body = document.createElement('div');
  body.className = 'nv-body';
  const sourcePane = document.createElement('div');
  sourcePane.className = 'nv-source';
  const readingPane = document.createElement('div');
  readingPane.className = 'nv-reading';
  readingPane.tabIndex = -1;
  const readingInner = document.createElement('div');
  readingInner.className = 'nv-reading-inner';
  readingPane.appendChild(readingInner);
  body.append(sourcePane, readingPane);
  root.append(strips, body);
  container.appendChild(root);

  // ---- state
  // the relation to the disk (path, sha, format, conflict, deletion, read only) lives in a session without DOM
  const ses = createDocSession({ vault: ctx.vault });
  const st = ses.state;
  let dirty = false;
  let mode = 'source';
  let destroyed = false;
  let isMarkdown = true;
  let retryDelay = 0;
  const timers = { save: 0, stats: 0, outline: 0, reading: 0, change: 0, retry: 0 };
  const cbs = { change: new Set(), dirty: new Set(), stats: new Set(), outline: new Set(), close: new Set() };
  let lastOutlineKey = '';
  let countCache = { doc: null, words: 0, chars: 0 };
  let readingHandle = null;
  let readingStale = true;
  let readingRenderSeq = 0;
  let readingText = ''; // the text that the reading pane shows
  let unsavedSince = 0;
  // expected values, so that scrolling by code does not react to its own scroll event
  const expectScroll = { source: null, reading: null };
  let syncMap = null;
  let rafScroll = 0;

  const settings = () => ctx.settings ?? {};
  const autosaveMs = () => Math.max(200, Number(settings().autosaveMs) || 1000);

  const comp = {
    lineNumbers: new S.Compartment(),
    fold: new S.Compartment(),
    spell: new S.Compartment(),
    readOnly: new S.Compartment(),
    indent: new S.Compartment(),
    lineSep: new S.Compartment(),
    lang: new S.Compartment(),
  };

  const lineNumberExt = () => (settings().lineNumbers !== false ? [V.lineNumbers(), V.highlightActiveLineGutter()] : []);
  const foldExt = () => (settings().foldGutter !== false ? foldGutterExt() : []);
  const spellExt = () =>
    V.EditorView.contentAttributes.of({
      spellcheck: settings().spellcheck ? 'true' : 'false',
      lang: getLanguage(),
      'aria-label': t('Text of the note'),
      autocorrect: 'off',
      autocapitalize: 'off',
    });
  const roExt = (ro) => [S.EditorState.readOnly.of(ro), V.EditorView.editable.of(!ro)];
  const langExt = () => (isMarkdown ? [markdownLanguage(), lineDecorations, indentFold] : []);

  const sources = completionSources(() => ctx, () => st.path);

  const keys = [
    { key: 'Mod-b', run: toggleWrap('**') },
    { key: 'Mod-i', run: toggleWrap('*') },
    { key: 'Mod-k', run: insertLink },
    { key: 'Mod-Enter', run: toggleTask },
    { key: 'Mod-h', run: openReplace },
    { key: 'Mod-s', run: () => (save(), true) },
    { key: 'Tab', run: C.indentMore, shift: C.indentLess },
  ];

  const updateListener = V.EditorView.updateListener.of((u) => {
    if (u.docChanged) {
      const user = u.transactions.some((tr) => tr.annotation(S.Transaction.userEvent) !== undefined && !tr.annotation(External));
      if (user) {
        if (!dirty) setDirty(true);
        scheduleSave();
        if (st.conflict || st.deleted || st.lastError) scheduleBackup();
      }
      syncMap = null;
      schedule('stats', cm.state.doc.length > 200000 ? 1200 : 350, emitStats);
      schedule('outline', outlineDelay(), emitOutline);
      schedule('change', 300, () => cbs.change.forEach((cb) => safe(cb, { path: st.path })));
      if (mode !== 'source') scheduleReading();
      else readingStale = true;
    } else if (u.selectionSet) {
      schedule('stats', 60, emitStats);
    }
    if (u.focusChanged && !u.view.hasFocus && dirty) save();
  });

  const domHandlers = V.EditorView.domEventHandlers({
    mousedown(e, view) {
      if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return false;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos == null) return false;
      const line = view.state.doc.lineAt(pos);
      const l = linkAt(line.text, pos - line.from);
      if (!l) return false;
      e.preventDefault();
      followLink(l, e.shiftKey);
      return true;
    },
    keydown(e) {
      if (e.key === 'Control' || e.key === 'Meta') root.classList.add('nv-ctrl');
      return false;
    },
    keyup(e) {
      if (e.key === 'Control' || e.key === 'Meta') root.classList.remove('nv-ctrl');
      return false;
    },
    blur() {
      root.classList.remove('nv-ctrl');
      return false;
    },
  });

  function makeState(text) {
    return S.EditorState.create({
      doc: text,
      extensions: [
        comp.lineNumbers.of(lineNumberExt()),
        comp.fold.of(foldExt()),
        V.highlightSpecialChars(),
        C.history(),
        V.drawSelection(),
        V.dropCursor(),
        S.EditorState.allowMultipleSelections.of(true),
        S.EditorState.tabSize.of(4),
        comp.indent.of(L.indentUnit.of(detectIndentUnit(text))),
        comp.lineSep.of(lineSepExt()),
        L.syntaxHighlighting(highlightStyle),
        AC.closeBrackets(),
        AC.autocompletion({ override: sources, icons: false, activateOnTyping: true, maxRenderedOptions: 60 }),
        V.rectangularSelection(),
        V.crosshairCursor(),
        V.highlightActiveLine(),
        SR.highlightSelectionMatches(),
        SR.search({ top: true }),
        comp.lang.of(langExt()),
        S.Prec.high(V.keymap.of(keys)),
        V.keymap.of([
          ...AC.closeBracketsKeymap,
          ...AC.completionKeymap,
          ...SR.searchKeymap,
          ...L.foldKeymap,
          ...C.defaultKeymap,
          ...C.historyKeymap,
        ]),
        V.EditorView.lineWrapping,
        comp.spell.of(spellExt()),
        comp.readOnly.of(roExt(st.readOnly)),
        editorPhrases,
        updateListener,
        domHandlers,
      ],
    });
  }

  const cm = new V.EditorView({ state: makeState(''), parent: sourcePane });

  // ---- helpers
  /** Mixed line ends stay in the text as they are; otherwise the file's own kind is put back on saving. */
  function lineSepExt() {
    return st.format.eol === 'mixed' ? S.EditorState.lineSeparator.of('\n') : [];
  }
  function safe(fn, ...args) {
    try {
      return fn(...args);
    } catch (err) {
      console.error(err);
    }
  }
  function schedule(name, ms, fn) {
    clearTimeout(timers[name]);
    timers[name] = setTimeout(() => {
      timers[name] = 0;
      if (!destroyed) fn();
    }, ms);
  }
  function outlineDelay() {
    return cm.state.doc.length > 200000 ? 1200 : 450;
  }
  function setDirty(v) {
    if (dirty === v) return;
    dirty = v;
    root.classList.toggle('is-dirty', v);
    cbs.dirty.forEach((cb) => safe(cb, v));
  }
  function docText() {
    return cm.state.doc.toString();
  }

  // ---- strips
  const stripEls = new Map();
  const stripState = new WeakMap(); // strip → { labels, msg, actions }
  function showStrip(kind, { text, tone = 'info', actions = [] }) {
    let el = stripEls.get(kind);
    if (!el) {
      el = document.createElement('div');
      el.className = 'nv-strip';
      el.dataset.kind = kind;
      stripEls.set(kind, el);
      strips.appendChild(el);
    }
    el.dataset.tone = tone;
    el.setAttribute('role', tone === 'error' || tone === 'warn' ? 'alert' : 'status');
    const msg = document.createElement('span');
    msg.className = 'nv-strip-text';
    msg.textContent = text;
    // The same strip can be shown again between pressing and releasing the mouse on one of its buttons,
    // because the editor loses focus and tries to save. The buttons must stay for the click to arrive.
    const labels = actions.map((a) => a.label).join('\n');
    const shown = stripState.get(el);
    stripState.set(el, { labels, msg, actions });
    if (shown?.labels === labels) {
      if (shown.msg.textContent !== text) shown.msg.textContent = text;
      stripState.get(el).msg = shown.msg;
      return;
    }
    const btns = actions.map(({ label, primary }, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'nv-strip-btn' + (primary ? ' is-primary' : '');
      b.textContent = label;
      b.addEventListener('click', () => stripState.get(el).actions[i].run());
      return b;
    });
    el.replaceChildren(msg, ...btns);
  }
  function hideStrip(kind) {
    stripEls.get(kind)?.remove();
    stripEls.delete(kind);
  }

  // ---- opening
  /**
    * Opens a note. Unsaved text of the current document is saved first; when that fails (conflict, io,
    * deleted, read only) the document is kept, the strip stays visible and false is returned.
    * null: another note was opened in the meantime.
   */
  async function open(p, opts = {}) {
    if (destroyed) return false;
    clearTimeout(timers.save);
    const r = await ses.switchTo(p, () => (destroyed ? st.savedText : docText()));
    if (destroyed) return false;
    if (r.stale) return null;
    if (r.blocked) {
      showSaveFailure(r.code);
      scheduleSave();
      return false;
    }
    if (r.same) {
      if (opts.heading != null) scrollToHeading(opts.heading);
      else if (opts.line != null) scrollToHeading(Number(opts.line));
      return true;
    }
    isMarkdown = /\.md$/i.test(p) || !/\.[^/]+$/.test(p);
    for (const k of [...stripEls.keys()]) hideStrip(k);
    clearTimeout(timers.retry);
    retryDelay = 0;
    cm.setState(makeState(r.text));
    setDirty(false);
    if (!r.ok) {
      showStrip('error', { tone: 'error', text: t('The note could not be opened. {reason}', { reason: errorText({ code: r.code }) }) });
      afterLoad();
      return false;
    }
    if (st.readOnly) showReadOnly();
    if (st.format.eol === 'mixed') {
      showStrip('eol', { tone: 'info', text: t('This file has mixed line endings. They are kept as they are.'), actions: [{ label: t('OK'), run: () => hideStrip('eol') }] });
    }
    if (isMarkdown) cm.dispatch({ selection: { anchor: startOffset(docText()) } });
    afterLoad();
    if (opts.heading != null) scrollToHeading(opts.heading);
    else if (opts.line != null) scrollToHeading(Number(opts.line));
    return true;
  }

  function afterLoad() {
    root.dataset.path = st.path ?? '';
    unsavedSince = 0;
    syncMap = null;
    lastOutlineKey = '';
    emitStats();
    emitOutline();
    readingStale = true;
    if (mode !== 'source') renderReading();
  }

  function showReadOnly() {
    showStrip('readonly', { tone: 'info', text: st.encoding ? t('This file is not saved as UTF-8. It is shown read only, so that it is not damaged.') : t('This file is read only. Editing is off.') });
  }

  // ---- saving
  function scheduleSave() {
    if (st.readOnly || st.conflict || st.deleted) return;
    // Autosave waits for a pause in typing, but never longer than five times its delay.
    unsavedSince ||= Date.now();
    const left = unsavedSince + autosaveMs() * 5 - Date.now();
    schedule('save', Math.max(0, Math.min(autosaveMs(), left)), () => save());
  }

  /** Text that cannot be saved is copied to file recovery while typing goes on, in case the window dies. */
  function scheduleBackup() {
    if (timers.backup) return;
    schedule('backup', BACKUP_MS, () => {
      if (dirty && (st.conflict || st.deleted || st.lastError)) ses.backup(docText(), { typing: true });
    });
  }

  /** Saves. Promise<boolean>; on false the text stays in memory and the strip shows why. */
  async function save(opts = {}) {
    clearTimeout(timers.save);
    unsavedSince = 0;
    if (!st.path) return true;
    const text = docText();
    if (!dirty && !opts.recreate && !st.conflict && !ses.isDirty(text)) return true; // nothing typed, nothing written
    const r = await ses.save(text, opts);
    if (r.ok) {
      onSaved(text);
      return true;
    }
    showSaveFailure(r.code);
    return false;
  }

  function onSaved(text) {
    retryDelay = 0;
    clearTimeout(timers.retry);
    for (const k of ['error', 'deleted', 'conflict']) hideStrip(k);
    if (destroyed) return;
    if (docText() === text) setDirty(false);
    else scheduleSave();
  }

  function showSaveFailure(code) {
    if (destroyed) return;
    if (dirty && code !== 'read-only') scheduleBackup();
    if (code === 'conflict') return showConflict();
    if (code === 'deleted') return showDeleted();
    if (code === 'read-only') {
      // only for files that read() reported as read only: the user cannot type there anyway
      showReadOnly();
      return;
    }
    if (code === 'write-denied') {
      // permission denied: the document stays editable and unsaved, and saving again really writes again
      retryDelay = Math.min(60000, retryDelay ? retryDelay * 2 : 5000);
      showStrip('error', {
        tone: 'error',
        text: t('There is no permission to write to this file. Your text is kept in memory. Once that is fixed, save again (Ctrl+S). Next automatic try in {seconds} s.', { seconds: Math.round(retryDelay / 1000) }),
        actions: [
          { label: t('Try again'), primary: true, run: () => save() },
          { label: t('Copy text'), run: () => navigator.clipboard?.writeText(docText()) },
          discardAction('error'),
        ],
      });
      schedule('retry', retryDelay, () => save());
      return;
    }
    // io and the rest: a visible warning and retries at growing intervals
    retryDelay = Math.min(60000, retryDelay ? retryDelay * 2 : 3000);
    showStrip('error', {
      tone: 'error',
      text: t('The note could not be saved. {reason} Your text is kept in memory. Next automatic try in {seconds} s.', { reason: errorText({ code: st.lastError?.code || code }), seconds: Math.round(retryDelay / 1000) }),
      actions: [{ label: t('Try again now'), primary: true, run: () => save() }, discardAction('error')],
    });
    schedule('retry', retryDelay, () => save());
  }

  /** "Close without saving": asks once more, then discard() and a request to close. */
  function discardAction(kind) {
    return {
      label: t('Close without saving'),
      run: () => {
        const el = stripEls.get(kind);
        if (!el) return;
        const msg = document.createElement('span');
        msg.className = 'nv-strip-text';
        msg.textContent = t('Your unsaved text will be discarded. A copy stays in file recovery. Are you sure?');
        const yes = document.createElement('button');
        yes.type = 'button';
        yes.className = 'nv-strip-btn is-danger';
        yes.textContent = t('Yes, close without saving');
        const no = document.createElement('button');
        no.type = 'button';
        no.className = 'nv-strip-btn';
        no.textContent = t('Cancel');
        const prev = [...el.childNodes];
        yes.addEventListener('click', async () => {
          const ok = await discard();
          if (ok) cbs.close.forEach((cb) => safe(cb, { reason: 'discard', path: st.path }));
        });
        no.addEventListener('click', () => el.replaceChildren(...prev));
        el.replaceChildren(msg, yes, no);
        no.focus();
      },
    };
  }

  /** Drops unsaved text on an explicit decision (after a copy in file recovery). */
  async function discard() {
    if (destroyed) return false;
    clearTimeout(timers.save);
    clearTimeout(timers.retry);
    const r = await ses.discard(docText());
    if (r.code === 'stale') return false;
    if (!r.ok) {
      showStrip('error', { tone: 'error', text: t('The recovery copy could not be written, so the text was kept.') });
      return false;
    }
    for (const k of ['error', 'deleted', 'conflict']) hideStrip(k);
    replaceDoc(r.text, true);
    cm.dispatch({ effects: comp.readOnly.reconfigure(roExt(st.readOnly)) });
    setDirty(false);
    return true;
  }

  function showConflict() {
    clearTimeout(timers.save);
    if (dirty) scheduleBackup();
    showStrip('conflict', {
      tone: 'warn',
      text: t('This note was changed somewhere else. Your text is still in memory. Which one should stay?'),
      actions: [
        { label: t('Load the version on disk'), run: () => resolveConflict('disk') },
        { label: t('Keep mine'), primary: true, run: () => resolveConflict('mine') },
        discardAction('conflict'),
      ],
    });
  }

  async function resolveConflict(choice) {
    if (!st.conflict) return;
    if (choice === 'disk') {
      // your own text stays in file recovery
      if (!(await ses.backup(docText(), { typing: true }))) {
        showStrip('error', { tone: 'error', text: t('The recovery copy could not be written, so the text was kept.') });
        return;
      }
      const text = ses.takeDisk();
      if (text == null) return;
      hideStrip('conflict');
      // stays in the undo history: Ctrl+Z brings your own text back
      replaceDoc(text, true);
      setDirty(false);
      return;
    }
    hideStrip('conflict');
    const text = docText();
    const r = await ses.save(text, { force: true });
    if (r.ok) onSaved(text);
    else showSaveFailure(r.code);
  }

  /** Replaces the document with the smallest change, so cursor and scroll position stay. */
  function replaceDoc(text, addToHistory) {
    // before the text: line ends are split by the new setting
    cm.dispatch({ effects: comp.lineSep.reconfigure(lineSepExt()) });
    const d = diffRange(docText(), text);
    if (!d) return;
    cm.dispatch({
      changes: d,
      annotations: [
        External.of(true),
        S.Transaction.addToHistory.of(!!addToHistory),
        ...(addToHistory ? [C.isolateHistory.of('full')] : []),
      ],
    });
    cm.dispatch({ effects: comp.indent.reconfigure(L.indentUnit.of(detectIndentUnit(text))) });
  }

  // ---- changes from outside
  async function externalChange(ev) {
    if (destroyed || !ev || !st.path) return;
    if (ev.type === 'rename' && ev.from === st.path && ev.path) {
      rename(ev.path);
      return;
    }
    if (ev.path !== st.path) return;
    if (ev.type === 'unlink') {
      ses.markDeleted();
      showDeleted();
      return;
    }
    if (ses.saving) await ses.saving;
    const r = await ses.read(st.path);
    if (destroyed || !r?.ok || ev.path !== st.path) return;
    const wasRO = st.readOnly;
    const e = ses.external(r, docText());
    if (e.back) hideStrip('deleted');
    if (e.kind === 'same') {
      if (e.back && dirty) scheduleSave();
      return;
    }
    if (e.kind === 'mode') {
      cm.dispatch({ effects: comp.readOnly.reconfigure(roExt(st.readOnly)) });
      if (st.readOnly) showReadOnly();
      else hideStrip('readonly');
      if (mode !== 'source') renderReading();
      return;
    }
    hideStrip('deleted');
    if (e.kind === 'reload') {
      if (wasRO !== st.readOnly) {
        cm.dispatch({ effects: comp.readOnly.reconfigure(roExt(st.readOnly)) });
        if (st.readOnly) showReadOnly();
        else hideStrip('readonly');
      }
      hideStrip('error');
      replaceDoc(e.text, false);
      setDirty(false);
      return;
    }
    showConflict();
  }

  function showDeleted() {
    clearTimeout(timers.save);
    if (dirty) scheduleBackup();
    showStrip('deleted', {
      tone: 'warn',
      text: t('This file was deleted or moved on disk. The text is still in memory; autosave has stopped.'),
      actions: [
        { label: t('Create it again'), primary: true, run: () => { setDirty(true); save({ recreate: true }); } },
        discardAction('deleted'),
      ],
    });
  }

  /** The file was moved or renamed: only the path changes; text and unsaved state stay. */
  function rename(newPath) {
    if (!newPath || newPath === st.path) return;
    ses.setPath(newPath);
    root.dataset.path = newPath;
    hideStrip('deleted');
    const md = /\.md$/i.test(newPath) || !/\.[^/]+$/.test(newPath);
    if (md !== isMarkdown) {
      isMarkdown = md;
      cm.dispatch({ effects: comp.lang.reconfigure(langExt()) });
    }
    if (dirty) scheduleSave();
    if (mode !== 'source') renderReading();
  }

  // ---- following links
  function followLink(l, newTab) {
    if (l.kind === 'wiki') {
      if (!l.target && l.heading) {
        scrollToHeading(l.heading);
        return;
      }
      let resolved = null;
      try {
        resolved = ctx.resolveLink(l.target, st.path);
      } catch { /* unresolved */ }
      ctx.openNote?.(resolved || l.target, { newTab, heading: l.heading || undefined, createIfMissing: !resolved });
      return;
    }
    const url = l.url;
    if (/^(https?:|mailto:)/i.test(url)) {
      window.notepelago?.openExternal?.(url);
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return;
    let target = url;
    try {
      target = decodeURIComponent(url);
    } catch { /* keep as is */ }
    const [file, heading] = target.split('#');
    if (!file && heading) return scrollToHeading(heading);
    let resolved = null;
    try {
      resolved = ctx.resolveLink(file.replace(/\.md$/i, ''), st.path);
    } catch { /* unresolved */ }
    ctx.openNote?.(resolved || file, { newTab, heading: heading || undefined, createIfMissing: !resolved });
  }

  // ---- statistics and outline
  function emitStats() {
    if (!cbs.stats.size) return;
    const s = stats();
    cbs.stats.forEach((cb) => safe(cb, s));
  }
  function stats() {
    const st = cm.state;
    const head = st.selection.main.head;
    const line = st.doc.lineAt(head);
    const sel = st.selection.main;
    let counts;
    if (sel.empty) {
      // only the cursor moved: the counts come from the cache
      if (countCache.doc !== st.doc) countCache = { doc: st.doc, ...countAll(st.doc.toString()) };
      counts = countCache;
    } else counts = countAll(st.sliceDoc(sel.from, sel.to));
    return {
      words: counts.words,
      chars: counts.chars,
      line: line.number,
      col: head - line.from + 1,
      selection: !sel.empty,
    };
  }
  function countAll(text) {
    return { words: countWords(text), chars: countChars(text) };
  }
  function outline() {
    return isMarkdown ? extractOutline(docText()) : [];
  }
  function emitOutline() {
    if (!cbs.outline.size) return;
    const o = outline();
    const key = JSON.stringify(o);
    if (key === lastOutlineKey) return;
    lastOutlineKey = key;
    cbs.outline.forEach((cb) => safe(cb, o));
  }

  // ---- scrolling to headings
  function scrollToHeading(x) {
    let line = null;
    if (typeof x === 'number') line = x;
    else {
      const want = normHeading(x);
      const h = outline().find((o) => normHeading(o.text) === want);
      if (h) line = h.line;
    }
    if (line == null) return false;
    const n = Math.max(1, Math.min(cm.state.doc.lines, line + 1));
    const pos = cm.state.doc.line(n).from;
    if (mode !== 'reading') {
      cm.dispatch({ selection: { anchor: pos }, effects: V.EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }) });
    }
    if (mode !== 'source') {
      const go = () => scrollReadingToLine(line, true);
      if (readingStale) renderReading().then(go);
      else go();
    }
    return true;
  }

  // ---- reading view
  function scheduleReading() {
    readingStale = true;
    const len = cm.state.doc.length;
    schedule('reading', 250 + Math.min(1500, Math.floor(len / 400)), renderReading);
  }

  async function renderReading() {
    const seq = ++readingRenderSeq;
    const mod = await loadReading();
    if (destroyed || seq !== readingRenderSeq) return;
    readingStale = false;
    syncMap = null;
    const top = readingPane.scrollTop;
    readingText = docText();
    if (!isMarkdown) {
      readingHandle?.destroy();
      readingHandle = null;
      const pre = document.createElement('pre');
      pre.className = 'nv-plain';
      pre.textContent = docText();
      readingInner.replaceChildren(pre);
      return;
    }
    readingHandle = mod.renderMarkdown(readingInner, docText(), ctx, {
      path: st.path,
      onTaskToggle: st.readOnly ? null : onTaskToggle,
      onNavigate,
    });
    readingPane.scrollTop = top;
  }

  function onTaskToggle(line, checked) {
    if (st.readOnly) return;
    const now = docText();
    if (readingText !== now) return renderReading(); // the box belongs to an older text: line numbers may have moved
    const next = setTaskAtLine(now, line, checked);
    const d = diffRange(now, next);
    if (!d) return;
    cm.dispatch({ changes: d, userEvent: 'input.task' });
    readingText = docText(); // the lines are the same, so the next box can be clicked at once
  }

  function onNavigate(target, info) {
    if (!target && info.heading) {
      scrollToHeading(info.heading);
      return;
    }
    if (info.path && info.path === st.path && info.heading) {
      scrollToHeading(info.heading);
      return;
    }
    ctx.openNote?.(info.path || target, { newTab: info.newTab, heading: info.heading || undefined, createIfMissing: !info.path });
  }

  // mapping between source lines and reading positions
  function buildSyncMap() {
    const base = readingInner.getBoundingClientRect().top;
    const list = [];
    for (const el of readingInner.querySelectorAll('[data-line]')) {
      if (el.closest('.embed-body')) continue;
      const line = Number(el.dataset.line);
      if (!Number.isFinite(line)) continue;
      list.push({ line, top: el.getBoundingClientRect().top - base });
    }
    list.sort((a, b) => a.line - b.line || a.top - b.top);
    const out = [];
    for (const it of list) if (!out.length || it.top >= out[out.length - 1].top) out.push(it);
    syncMap = out;
    return out;
  }

  function readingTopForLine(line) {
    const map = syncMap ?? buildSyncMap();
    if (!map.length) return 0;
    let i = 0;
    while (i + 1 < map.length && map[i + 1].line <= line) i++;
    const a = map[i];
    const b = map[i + 1];
    if (!b || line < a.line) return a.top;
    return a.top + ((b.top - a.top) * (line - a.line)) / Math.max(1, b.line - a.line);
  }

  function lineForReadingTop(top) {
    const map = syncMap ?? buildSyncMap();
    if (!map.length) return 0;
    let i = 0;
    while (i + 1 < map.length && map[i + 1].top <= top) i++;
    const a = map[i];
    const b = map[i + 1];
    if (!b || top < a.top) return a.line;
    return a.line + ((b.line - a.line) * (top - a.top)) / Math.max(1, b.top - a.top);
  }

  function scrollReadingToLine(line, exact) {
    const y = readingTopForLine(line);
    setScroll('reading', Math.max(0, y - (exact ? 16 : 0)));
  }

  function setScroll(which, y) {
    const el = which === 'reading' ? readingPane : cm.scrollDOM;
    const max = el.scrollHeight - el.clientHeight;
    const v = Math.round(Math.max(0, Math.min(max, y)));
    if (Math.abs(el.scrollTop - v) < 1) return;
    expectScroll[which] = v;
    el.scrollTop = v;
  }

  function consumeExpected(which, el) {
    const e = expectScroll[which];
    if (e == null) return false;
    expectScroll[which] = null;
    return Math.abs(el.scrollTop - e) <= 2;
  }

  function onSourceScroll() {
    if (consumeExpected('source', cm.scrollDOM)) return;
    if (mode !== 'split' || readingStale) return;
    cancelAnimationFrame(rafScroll);
    rafScroll = requestAnimationFrame(() => {
      const top = cm.scrollDOM.scrollTop;
      const block = cm.lineBlockAtHeight(top);
      const ln = cm.state.doc.lineAt(block.from).number - 1;
      const frac = block.height ? Math.max(0, Math.min(1, (top - block.top) / block.height)) : 0;
      setScroll('reading', readingTopForLine(ln + frac));
    });
  }

  function onReadingScroll() {
    if (consumeExpected('reading', readingPane)) return;
    if (mode !== 'split' || readingStale) return;
    cancelAnimationFrame(rafScroll);
    rafScroll = requestAnimationFrame(() => {
      const ln = lineForReadingTop(readingPane.scrollTop);
      const whole = Math.floor(ln);
      const n = Math.max(1, Math.min(cm.state.doc.lines, whole + 1));
      const block = cm.lineBlockAt(cm.state.doc.line(n).from);
      setScroll('source', block.top + (ln - whole) * block.height);
    });
  }

  cm.scrollDOM.addEventListener('scroll', onSourceScroll, { passive: true });
  readingPane.addEventListener('scroll', onReadingScroll, { passive: true });
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => (syncMap = null)) : null;
  ro?.observe(readingInner);

  // ---- mode
  function setMode(m) {
    if (!MODES.includes(m) || destroyed) return;
    const prev = mode;
    const focused = body.contains(document.activeElement);
    mode = m;
    body.dataset.mode = m;
    if (focused) view.focus(); // the pane that had it may be gone
    if (m === 'source') {
      cancelReading();
      if (prev !== 'source') queueMicrotask(() => cm.requestMeasure());
      return;
    }
    if (dirty) save();
    // show the same line in the reading view
    const topLine = cm.state.doc.lineAt(cm.lineBlockAtHeight(cm.scrollDOM.scrollTop).from).number - 1;
    const after = () => {
      if (!destroyed && prev === 'source') scrollReadingToLine(topLine);
    };
    if (readingStale || !readingInner.firstChild) renderReading().then(after);
    else after();
    if (m === 'split') cm.requestMeasure();
  }
  function cancelReading() {
    clearTimeout(timers.reading);
    readingStale = true;
  }

  // ---- settings
  function applySettings() {
    const s = settings();
    root.style.setProperty('--nv-font-size', (Number(s.fontSize) || 15) + 'px');
    root.classList.toggle('is-readable', !!s.readableLineLength);
    cm.dispatch({
      effects: [
        comp.lineNumbers.reconfigure(lineNumberExt()),
        comp.fold.reconfigure(foldExt()),
        comp.spell.reconfigure(spellExt()),
      ],
    });
  }
  const offSettings = typeof ctx.onSettings === 'function' ? ctx.onSettings(() => !destroyed && applySettings()) : null;
  applySettings();
  body.dataset.mode = mode;

  // ---- focus and visibility
  const onFocusIn = () => {
    activeView = view;
  };
  root.addEventListener('focusin', onFocusIn);
  const onVisibility = () => {
    if (document.visibilityState === 'hidden' && dirty) save();
  };
  document.addEventListener('visibilitychange', onVisibility);

  // ---- last resort: text that cannot be saved on close is never dropped
  async function lastResort(text, code) {
    const kept = await ses.backup(text);
    const out = { ok: false, code, kept };
    if (code === 'conflict' || code === 'io') {
      // a separate conflict copy next to the note; the file itself is not touched
      const stamp = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const time = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
      const suffix = ` ${t('(conflict {time})', { time })}`;
      const copyPath = st.path.replace(/(\.md)?$/i, (m) => suffix + (m || ''));
      try {
        const r = await ctx.vault.create(copyPath, encodeContent(text, st.format));
        if (r?.ok) out.savedAs = r.path ?? copyPath;
      } catch { /* the copy in file recovery is enough */ }
    }
    if (!kept && !out.savedAs) console.error('Note could be neither saved nor backed up:', st.path);
    return out;
  }

  // ---- public interface
  const view = {
    get path() {
      return st.path;
    },
    get mode() {
      return mode;
    },
    get readOnly() {
      return st.readOnly;
    },
    get hasConflict() {
      return !!st.conflict;
    },
    /** The file could not be read; opening it again tries once more. */
    get unread() {
      return st.unread;
    },
    get isDeleted() {
      return st.deleted;
    },
    open,
    isDirty: () => ses.isDirty(docText()),
    save,
    discard,
    /** Called when the user confirms "Close without saving": cb({ reason:'discard', path }). */
    onRequestClose: (cb) => sub(cbs.close, cb),
    setMode,
    focus() {
      if (mode === 'reading') readingPane.focus();
      else cm.focus();
    },
    getSelection() {
      return cm.state.selection.ranges.filter((r) => !r.empty).map((r) => cm.state.sliceDoc(r.from, r.to)).join('\n');
    },
    /** With several selections, the text takes the place of the first one and the others are removed. */
    replaceSelection(text) {
      if (st.readOnly) return false;
      const { ranges } = cm.state.selection;
      const first = ranges.find((r) => !r.empty) ?? ranges[0];
      cm.dispatch(cm.state.changeByRange((r) => {
        const insert = r === first ? String(text) : '';
        return { changes: { from: r.from, to: r.to, insert }, range: S.EditorSelection.cursor(r.from + insert.length) };
      }), { userEvent: 'input.replace', scrollIntoView: true });
      return true;
    },
    insertAtCursor(text) {
      if (st.readOnly) return false;
      const head = cm.state.selection.main.head;
      const s = String(text);
      cm.dispatch({ changes: { from: head, insert: s }, selection: { anchor: head + s.length }, userEvent: 'input', scrollIntoView: true });
      return true;
    },
    scrollToHeading,
    stats,
    outline,
    onChange: (cb) => sub(cbs.change, cb),
    onDirty: (cb) => sub(cbs.dirty, cb),
    onStats: (cb) => sub(cbs.stats, cb),
    onOutline: (cb) => sub(cbs.outline, cb),
    externalChange,
    rename,
    /**
      * Closes the view. Unsaved text is saved first; if that fails it is not dropped but copied to
      * file recovery (and, on conflict or io, to a separate conflict file). Promise: true | { ok:false, code, kept, savedAs }.
      * Before closing, the workspace should try `await view.save()` and keep the tab open on false.
     */
    destroy() {
      if (destroyed) return Promise.resolve(true);
      const text = docText();
      const needSave = !!st.path && ses.isDirty(text);
      destroyed = true;
      for (const k of Object.keys(timers)) clearTimeout(timers[k]);
      cancelAnimationFrame(rafScroll);
      cm.scrollDOM.removeEventListener('scroll', onSourceScroll);
      readingPane.removeEventListener('scroll', onReadingScroll);
      root.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('visibilitychange', onVisibility);
      ro?.disconnect();
      if (typeof offSettings === 'function') offSettings();
      readingHandle?.destroy();
      readingHandle = null;
      for (const set of Object.values(cbs)) set.clear();
      views.delete(view);
      if (activeView === view) activeView = null;
      cm.destroy();
      root.remove();
      if (!needSave) return ses.saving ? ses.saving.then(() => true) : Promise.resolve(true);
      return (async () => {
        const r = await ses.save(text);
        return r.ok ? true : lastResort(text, r.code);
      })();
    },
    // used by the command registry
    _cmd(fn) {
      if (mode === 'reading') return false;
      cm.focus();
      return fn(cm);
    },
    get _cm() {
      return cm;
    },
  };

  function sub(set, cb) {
    set.add(cb);
    return () => set.delete(cb);
  }

  views.add(view);
  registerCommands(ctx);
  return view;
}

