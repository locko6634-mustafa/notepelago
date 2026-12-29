// File recovery: saved versions of the active note, with preview and restore.
import { t, n, locale } from '../../i18n/index.js';
import { h, clear } from '../../ui/dom.js';
import { modal, confirmDialog } from '../shell/dialogs.js';
import { openPicker } from './picker.js';
import { errorText, fold, noteName, unwrap } from '../core/util.js';

const timeFmt = new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' });

/** Notes that were deleted, or never saved, but still have a version in file recovery. */
export async function openLost(ws) {
  let files = [];
  try {
    files = unwrap(await ws.vault.lost()).files;
  } catch (err) {
    return ws.toast(t('The saved versions could not be loaded. {reason}', { reason: errorText(err) }), 'error');
  }
  if (!files.length) return ws.toast(t('No deleted note has a saved version.'));
  return openPicker({
    host: ws.root,
    label: t('Deleted and lost notes'),
    placeholder: t('Which note should come back?'),
    search: (q) => files.filter((f) => fold(f.path).includes(fold(q.trim())))
      .map((f) => ({ title: noteName(f.path), hint: timeFmt.format(new Date(f.time)), value: f.path })),
    onChoose: (path) => openRecovery(ws, path),
  });
}

export async function openRecovery(ws, path = ws.tabs.activePath()) {
  if (!path) return ws.toast(t('Open a note first.'), 'warn');
  let versions = [];
  try {
    versions = unwrap(await ws.vault.history(path)).versions || [];
  } catch (err) {
    return ws.toast(t('The saved versions could not be loaded. {reason}', { reason: errorText(err) }), 'error');
  }
  const list = h('ul', { class: 'rc-list scroll-thin', attrs: { role: 'listbox', 'aria-label': t('Saved versions') } });
  const preview = h('pre', { class: 'rc-preview scroll-thin', attrs: { tabindex: '0', 'aria-label': t('Version preview') } });
  let chosen = null;
  let chosenContent = null;

  async function pick(v, btn) {
    list.querySelectorAll('[aria-selected="true"]').forEach((x) => x.setAttribute('aria-selected', 'false'));
    btn.setAttribute('aria-selected', 'true');
    chosen = v;
    chosenContent = null;
    preview.textContent = t('Loading…');
    try {
      chosenContent = unwrap(await ws.vault.readVersion(path, v.id)).content ?? '';
      if (chosen === v) preview.textContent = chosenContent || t('(empty)');
    } catch (err) {
      preview.textContent = errorText(err);
    }
  }

  clear(list);
  if (!versions.length) {
    list.append(h('li', { class: 'nw-empty', text: t('There are no saved versions of this file. A version is kept before a file is overwritten, renamed or deleted.') }));
  }
  for (const v of versions) {
    const btn = h('button', {
      class: 'rc-row',
      attrs: { type: 'button', role: 'option', 'aria-selected': 'false' },
      on: { click: () => pick(v, btn) },
    }, [
      h('span', { text: timeFmt.format(new Date(v.time)) }),
      h('span', { class: 'rc-row__size', text: n(v.size, '{n} byte', '{n} bytes') }),
    ]);
    list.append(h('li', {}, [btn]));
  }

  const body = h('div', { class: 'rc' }, [list, preview]);
  const result = await modal({
    title: t('File recovery: {name}', { name: noteName(path) }),
    body,
    className: 'nw-dialog--wide',
    buttons: [
      { label: t('Close'), value: null },
      { label: t('Restore this version'), kind: 'primary', value: () => (chosenContent !== null ? chosenContent : null) },
    ],
    onOpen: () => {
      const first = list.querySelector('.rc-row');
      if (first) first.click();
    },
  });
  if (typeof result !== 'string') return null;
  if (!ws.index.exists(path)) return bringBack(ws, path, result);
  if (ws.index.isReadOnly(path)) return ws.toast(t('This file is read only and cannot be restored.'), 'warn');
  const ok = await confirmDialog({
    title: t('Restore version'),
    message: t('The text of “{name}” is replaced with the selected version. The current text is kept in the recovery list too.', { name: noteName(path) }),
    okText: t('Restore'),
  });
  if (!ok) return null;
  try {
    await ws.tabs.saveAll();
    const cur = unwrap(await ws.vault.read(path));
    // snapshot:'force' keeps the current text as a version too, whatever the 5 minute limit says
    unwrap(await ws.vault.write(path, result, cur.sha256, { snapshot: 'force' }));
    ws.notifyWritten(path);
    ws.toast(t('Version restored.'));
  } catch (err) {
    ws.toast(t('The version could not be restored. {reason}', { reason: errorText(err) }), 'error');
  }
  return null;
}

/** The file is gone: it is created again. An open tab of the deleted file sees it come back. */
async function bringBack(ws, path, text) {
  try {
    unwrap(await ws.vault.create(path, text));
    await ws.index.refresh(path);
    ws.toast(t('Version restored.'));
    return await ws.openNote(path);
  } catch (err) {
    return ws.toast(t('The version could not be restored. {reason}', { reason: errorText(err) }), 'error');
  }
}
