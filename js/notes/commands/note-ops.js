// Note operations: daily note, insert template, extract selection to a new note, merge into another note.
import { t, locale } from '../../i18n/index.js';
import { confirmDialog, promptDialog } from '../shell/dialogs.js';
import { openPicker } from './picker.js';
import {
  dirname, errorText, fold, formatDate, fuzzyScore, isMd, joinPath, noteName, safeName, stripMd, unwrap,
} from '../core/util.js';

/** Template variables: {{date}}, {{time}}, {{title}}, {{date:FORMAT}}, {{time:FORMAT}}, {{TODAY}} */
export function applyTemplate(text, { title = '', now = new Date(), dateFormat = 'YYYY-MM-DD' } = {}) {
  return String(text)
    .replace(/\{\{\s*date\s*:\s*([^}]+?)\s*\}\}/gi, (_m, f) => formatDate(now, f))
    .replace(/\{\{\s*time\s*:\s*([^}]+?)\s*\}\}/gi, (_m, f) => formatDate(now, f))
    .replace(/\{\{\s*date\s*\}\}/gi, formatDate(now, dateFormat))
    .replace(/\{\{\s*time\s*\}\}/gi, formatDate(now, 'HH:mm'))
    .replace(/\{\{\s*title\s*\}\}/gi, title)
    .replace(/\{\{\s*TODAY\s*\}\}/g, formatDate(now, 'YYYY-MM-DD'));
}

export function templatesOf(ws) {
  const folder = String(ws.settings.values.templatesFolder || '').replace(/^\/+|\/+$/g, '');
  const prefix = folder ? `${folder}/` : '';
  const out = [];
  for (const e of ws.index.entries.values()) {
    if (e.type === 'file' && isMd(e.path) && (!prefix || e.path.startsWith(prefix))) out.push({ path: e.path, name: noteName(e.path) });
  }
  return prefix ? out.sort((a, b) => a.name.localeCompare(b.name, locale())) : [];
}

/** Fuzzy note search for the picker (quick switcher and merge). */
export function noteSearch(ws, { exclude = null } = {}) {
  return (q) => {
    const fq = fold(q.trim());
    const recent = ws.session.recent || [];
    const out = [];
    for (const n of ws.index.notes.values()) {
      if (n.path === exclude) continue;
      if (!fq) {
        const r = recent.indexOf(n.path);
        out.push({ score: r === -1 ? -1000 - (Date.now() - (n.mtime || 0)) / 1e9 : 1000 - r, n, alias: '' });
        continue;
      }
      // Every word has to match somewhere (name, path, alias or title); the scores add up.
      const fields = [
        [fold(n.name), 0, ''],
        [fold(stripMd(n.path)), -40, ''],
        ...(n.title && n.title !== n.name ? [[fold(n.title), -10, '']] : []),
        ...n.aliases.map((a) => [fold(a), -5, a]),
      ];
      let best = 0;
      let alias = '';
      for (const term of fq.split(/\s+/).filter(Boolean)) {
        let termBest = -1;
        for (const [text, bias, al] of fields) {
          const sc = fuzzyScore(term, text);
          if (sc >= 0 && sc + bias > termBest) {
            termBest = Math.max(0, sc + bias);
            if (al) alias = al;
          }
        }
        if (termBest < 0) {
          best = -1;
          break;
        }
        best += termBest;
      }
      if (best >= 0) out.push({ score: best, n, alias });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 60).map(({ n, alias }) => {
      const folder = dirname(n.path) || t('top level');
      return { title: alias || n.name, sub: alias ? `${n.name} · ${folder}` : folder, value: n.path };
    });
  };
}

export function createNoteOps(ws) {
  const { index, vault } = ws;

  async function dailyNote() {
    const s = ws.settings.values;
    const folder = String(s.dailyFolder || '').replace(/^\/+|\/+$/g, '');
    const name = formatDate(new Date(), s.dailyFormat || 'YYYY-MM-DD');
    const path = joinPath(folder, `${safeName(name) || formatDate(new Date())}.md`);
    if (index.exists(path)) return ws.openNote(path);
    if (index.isReadOnly(path)) {
      ws.toast(t('The daily notes folder is read only: {folder}. Change it in Settings.', { folder }), 'warn');
      return null;
    }
    let content = '';
    if (s.dailyTemplate && index.exists(s.dailyTemplate)) {
      try {
        content = applyTemplate(unwrap(await vault.read(s.dailyTemplate)).content, { title: noteName(path) });
      } catch (err) {
        ws.toast(t('The template could not be read. {reason}', { reason: errorText(err) }), 'warn');
      }
    }
    try {
      unwrap(await vault.create(path, content));
    } catch (err) {
      ws.toast(t('The daily note could not be created. {reason}', { reason: errorText(err) }), 'error');
      return null;
    }
    await index.refresh(path);
    return ws.openNote(path);
  }

  function insertTemplate() {
    const view = ws.tabs.activeView();
    const path = ws.tabs.activePath();
    if (!view || !path) return ws.toast(t('Open a note first.'), 'warn');
    if (index.isReadOnly(path)) return ws.toast(t('This note is read only.'), 'warn');
    const list = templatesOf(ws);
    if (!list.length) {
      const folder = ws.settings.values.templatesFolder;
      return ws.toast(folder ? t('No templates found in {folder}.', { folder }) : t('No templates folder is set.'), 'warn');
    }
    openPicker({
      host: ws.root,
      label: t('Insert template'),
      placeholder: t('Choose a template…'),
      search: (q) => {
        const fq = fold(q.trim());
        return list
          .map((tpl) => ({ tpl, s: fq ? fuzzyScore(fq, fold(tpl.name)) : 0 }))
          .filter((x) => x.s >= 0)
          .sort((a, b) => b.s - a.s)
          .map(({ tpl }) => ({ title: tpl.name, sub: tpl.path, value: tpl.path }));
      },
      onChoose: async (tplPath) => {
        try {
          const text = applyTemplate(unwrap(await vault.read(tplPath)).content, { title: noteName(path) });
          view.insertAtCursor(text);
          view.focus();
        } catch (err) {
          ws.toast(t('The template could not be inserted. {reason}', { reason: errorText(err) }), 'error');
        }
      },
      onClose: () => view.focus(),
    });
    return null;
  }

  async function extractSelection() {
    const view = ws.tabs.activeView();
    const path = ws.tabs.activePath();
    if (!view || !path) return ws.toast(t('Open a note first.'), 'warn');
    if (index.isReadOnly(path)) return ws.toast(t('This note is read only.'), 'warn');
    const sel = view.getSelection();
    if (!sel || !sel.trim()) return ws.toast(t('Select the text to move to a new note first.'), 'warn');
    const firstLine = sel.trim().split('\n')[0].replace(/^\s*(#+|[-*+>]|\d+[.)])\s*(\[.\]\s*)?/, '').replace(/[*_`[\]]/g, '').replace(/:\s*$/, '');
    const name = await promptDialog({
      title: t('Move selection to a new note'),
      label: t('Name of the new note'),
      value: safeName(firstLine).slice(0, 60) || t('Untitled'),
      okText: t('Move'),
      validate: (v) => (safeName(v) ? null : t('This name is not valid.')),
    });
    if (!name) return view.focus();
    const dir = index.isReadOnly(joinPath(dirname(path), 'x.md')) ? (ws.settings.values.newNoteFolder || '') : dirname(path);
    const target = index.uniquePath(dir, safeName(name), 'md');
    try {
      unwrap(await vault.create(target, sel));
    } catch (err) {
      return ws.toast(t('The note could not be created. {reason}', { reason: errorText(err) }), 'error');
    }
    await index.refresh(target);
    view.replaceSelection(`[[${index.linkTextFor(target, path)}]]`);
    view.focus();
    ws.toast(t('Created “{name}”. The selection is now a link to it.', { name: noteName(target) }));
    return null;
  }

  function mergeInto() {
    const path = ws.tabs.activePath();
    if (!path || !isMd(path)) return ws.toast(t('Open a note first.'), 'warn');
    if (index.isReadOnly(path)) return ws.toast(t('This note is read only and cannot be merged.'), 'warn');
    openPicker({
      host: ws.root,
      label: t('Merge into another note'),
      placeholder: t('Add “{name}” to the end of which note?', { name: noteName(path) }),
      search: noteSearch(ws, { exclude: path }),
      onChoose: async (target) => {
        if (index.isReadOnly(target)) return ws.toast(t('The target note is read only.'), 'warn');
        const ok = await confirmDialog({
          title: t('Merge notes'),
          message: t('The text of “{from}” is added to the end of “{to}”, and “{from}” moves to the trash, where you can restore it. Links to the old note are not changed.', { from: noteName(path), to: noteName(target) }),
          okText: t('Merge'),
          danger: true,
        });
        if (!ok) return null;
        try {
          await ws.tabs.saveAll();
          for (const p of [path, target]) {
            if (ws.tabs.tabsFor(p).some((tab) => tab.view?.isDirty())) return ws.toast(t('“{name}” could not be saved, so nothing was merged.', { name: noteName(p) }), 'error');
          }
          const from = unwrap(await vault.read(path));
          if (from.encoding) return ws.toast(t('“{name}” is not saved as UTF-8 and cannot be merged.', { name: noteName(path) }), 'error');
          const body = (from.content || '').replace(/^---\r?\n[\s\S]*?\r?\n(---|\.\.\.)\r?\n?/, '').trim();
          const dst = unwrap(await vault.read(target));
          const sep = dst.content.endsWith('\n') ? '\n' : '\n\n';
          unwrap(await vault.write(target, `${dst.content}${sep}${body}\n`, dst.sha256));
          ws.notifyWritten(target);
          await ws.tabs.closePath(path);
          unwrap(await vault.trash(path));
          await index.refresh(path);
          await ws.openNote(target);
          ws.toast(t('Merged into “{name}”.', { name: noteName(target) }));
        } catch (err) {
          ws.toast(t('The notes could not be merged. {reason}', { reason: errorText(err) }), 'error');
        }
        return null;
      },
    });
    return null;
  }

  return { dailyNote, insertTemplate, extractSelection, mergeInto };
}

/** Checks the name of a new note; returns the problem or null. */
export function validateNoteName(v) {
  if (!safeName(v)) return t('This name is not valid.');
  if (/[\\/:*?"<>|]/.test(v)) return t('A name cannot contain these characters: {characters}', { characters: '\\ / : * ? " < > |' });
  return null;
}

