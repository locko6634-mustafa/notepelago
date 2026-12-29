// The relation between a note and the disk. Independent of the DOM and CodeMirror (tested in Node).
// Rule: no code path drops unsaved text without a decision by the user.
//   - leave(text): tries to save before moving to another note. When that fails it returns
//     { ok:false } and changes nothing, and the view must keep its document.
//   - discard(text): only on an explicit decision; writes a recovery copy first.

import { decodeContent, encodeContent } from './text.js';

/**
  * vault: ctx.vault (read, write, keep).
 */
export function createDocSession({ vault }) {
  const s = {
    path: null,
    sha: null,
    format: { bom: false, eol: 'lf' },
    savedText: '',
    readOnly: false,
    unread: false, // the file could not be read, so there is nothing to show
    encoding: '', // 'unknown': not UTF-8, so it cannot be written back unchanged
    deleted: false,
    conflict: null, // { content, sha256 } the version on disk
    lastError: null, // { code, message }
  };
  let saving = null;
  let draft = ''; // name of the recovery copy while one problem lasts
  let turn = 0; // the latest switchTo() wins

  const isDirty = (text) => text !== s.savedText;

  /** Reads from disk; does not change the state. */
  async function read(path) {
    try {
      return await vault.read(path);
    } catch (err) {
      return { ok: false, code: 'io', message: String(err?.message ?? err) };
    }
  }

  /** Loads the result of read() into this session; returns the editor text. */
  function commit(path, res) {
    s.path = path;
    draft = '';
    s.conflict = null;
    s.deleted = false;
    s.lastError = null;
    s.unread = !res?.ok;
    if (!res?.ok) {
      s.sha = null;
      s.savedText = '';
      s.readOnly = true;
      s.format = { bom: false, eol: 'lf' };
      s.lastError = { code: res?.code || 'io', message: res?.message || res?.code || 'unknown error' };
      return '';
    }
    const dec = decodeContent(res.content);
    s.format = dec.format;
    s.sha = res.sha256 ?? null;
    s.savedText = dec.text;
    s.readOnly = !!res.readOnly;
    s.encoding = res.encoding ?? '';
    return dec.text;
  }

  /**
    * Saves. opts.recreate: create a deleted file again. opts.force: overwrite the version on disk on
    * purpose during a conflict (sends snapshot:'force').
    * Returns { ok:true, wrote:boolean } | { ok:false, code, message? }
   */
  async function save(text, opts = {}) {
    while (saving) await saving;
    if (!s.path) return { ok: true, wrote: false };
    if (s.readOnly) return isDirty(text) ? { ok: false, code: 'read-only' } : { ok: true, wrote: false };
    if (s.deleted && !opts.recreate) return isDirty(text) ? { ok: false, code: 'deleted' } : { ok: true, wrote: false };
    if (s.conflict && !opts.force) return { ok: false, code: 'conflict' };
    if (!isDirty(text) && !s.deleted && !s.conflict) return { ok: true, wrote: false };
    const p = run(text, opts);
    saving = p;
    try {
      return await p;
    } finally {
      if (saving === p) saving = null;
    }
  }

  async function run(text, opts) {
    const writingPath = s.path;
    const expected = s.deleted ? null : opts.force && s.conflict ? s.conflict.sha256 : s.sha;
    const content = encodeContent(text, s.format);
    let res;
    try {
      res = opts.force && !s.deleted
        ? await vault.write(writingPath, content, expected, { snapshot: 'force' })
        : await vault.write(writingPath, content, expected);
    } catch (err) {
      res = { ok: false, code: 'io', message: String(err?.message ?? err) };
    }
    if (writingPath !== s.path) return res?.ok ? { ok: true, wrote: true } : { ok: false, code: res?.code || 'io' };
    if (res?.ok) {
      s.sha = res.sha256 ?? s.sha;
      s.savedText = text;
      s.deleted = false;
      s.conflict = null;
      s.lastError = null;
      draft = '';
      return { ok: true, wrote: true };
    }
    const code = res?.code || 'io';
    if (code === 'conflict' || (code === 'exists' && expected === null)) {
      let current = res.current;
      if (!current) {
        const r = await read(writingPath);
        if (r?.ok) current = { content: r.content, sha256: r.sha256 };
      }
      s.conflict = current ?? { content: null, sha256: null };
      return { ok: false, code: 'conflict' };
    }
    if (code === 'not-found') {
      s.deleted = true;
      return { ok: false, code: 'deleted' };
    }
    if (code === 'read-only' || code === 'forbidden') {
      // A rejected write (permissions) does not make the document read only for good: it stays editable
      // and unsaved, and the next save really writes again. Read only comes from read() alone.
      s.lastError = { code: 'write-denied', message: res?.message || code };
      return { ok: false, code: 'write-denied', message: res?.message };
    }
    s.lastError = { code, message: res?.message || code };
    return { ok: false, code: 'io', message: res?.message || code };
  }

  /** Before moving to another document or closing. On ok:false the caller must keep the document. */
  async function leave(text) {
    if (!isDirty(text)) return { ok: true, wrote: false };
    return save(text);
  }

  /**
    * The open() flow of the view: leave the current text, then read and load the new file.
    * `current` returns the editor text; typing goes on while the new file is being read.
    * Returns { ok:true, text, res } | { ok:false, code } (the note could not be read)
    *   | { ok:false, blocked:true, code } (the current text could not be saved, nothing changed)
    *   | { ok:false, stale:true } (another note was opened meanwhile, nothing changed).
   */
  async function switchTo(path, current) {
    const mine = ++turn;
    let res = null;
    for (;;) {
      if (s.path && isDirty(current())) {
        if (path === s.path) return { ok: true, same: true, text: current() }; // do not overwrite unsaved text by reading again
        const left = await leave(current());
        if (mine !== turn) return { ok: false, stale: true };
        if (!left.ok) return { ok: false, code: left.code, blocked: true };
        continue; // more may have been typed during the save
      }
      if (res) break;
      res = await read(path);
      if (mine !== turn) return { ok: false, stale: true };
    }
    const text = commit(path, res);
    return { ok: !!res?.ok, text, res, code: res?.ok ? undefined : res?.code };
  }

  /**
    * Keeps a copy of the text in file recovery (last resort). Returns whether that worked.
    * typing: a copy while the text cannot be saved; the next one replaces it until the problem is solved.
   */
  async function backup(text, { typing = false } = {}) {
    if (!s.path) return false;
    if (typing) draft ||= `${Date.now()}-${Math.random()}`;
    try {
      return !!(await vault.keep(s.path, encodeContent(text, s.format), typing ? { draft } : {}))?.ok;
    } catch {
      return false;
    }
  }

  /**
    * Drops unsaved text on an explicit decision: writes a copy, then moves to a clean state.
    * Returns the version on disk if there is one, otherwise the last saved text; the view loads it.
   */
  async function discard(text) {
    const path = s.path;
    if (isDirty(text) && !(await backup(text))) return { ok: false, code: 'backup-failed' };
    let next = s.savedText;
    if (!s.deleted && path) {
      const r = await read(path);
      if (s.path !== path) return { ok: false, code: 'stale' };
      if (r?.ok) next = commit(path, r);
    }
    s.conflict = null;
    s.lastError = null;
    draft = '';
    if (s.deleted) s.savedText = next;
    return { ok: true, text: next };
  }

  /** "Load the version on disk" during a conflict: returns that text. */
  function takeDisk() {
    if (!s.conflict || s.conflict.content == null) return null;
    const dec = decodeContent(s.conflict.content);
    s.format = dec.format;
    s.sha = s.conflict.sha256;
    s.savedText = dec.text;
    s.conflict = null;
    s.deleted = false;
    draft = '';
    return dec.text;
  }

  /**
    * A change from outside (result of read). Returns 'same' | 'mode' (only read only changed) |
    * 'reload' (with text) | 'conflict'. back: the file had been deleted and is there again.
   */
  function external(res, text) {
    if (!res?.ok) return { kind: 'same' };
    const back = s.deleted;
    s.deleted = false;
    s.unread = false;
    if (res.sha256 === s.sha) {
      // same content, but the permissions may have changed (chmod): update the mode
      if (!!res.readOnly !== s.readOnly && !isDirty(text)) {
        s.readOnly = !!res.readOnly;
        return { kind: 'mode', readOnly: s.readOnly, back };
      }
      return { kind: 'same', back };
    }
    if (!isDirty(text) && !s.conflict) {
      const dec = decodeContent(res.content);
      s.format = dec.format;
      s.sha = res.sha256;
      s.savedText = dec.text;
      s.readOnly = !!res.readOnly;
      s.encoding = res.encoding ?? '';
      return { kind: 'reload', text: dec.text };
    }
    s.conflict = { content: res.content, sha256: res.sha256 };
    return { kind: 'conflict' };
  }

  return {
    state: s,
    isDirty,
    read,
    commit,
    save,
    leave,
    switchTo,
    backup,
    discard,
    takeDisk,
    external,
    markDeleted() {
      s.deleted = true;
    },
    setPath(p) {
      s.path = p;
      s.deleted = false;
    },
    get saving() {
      return saving;
    },
  };
}
