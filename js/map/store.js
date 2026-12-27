// Storage for layout and settings: the preload bridge in Electron, localStorage in a browser.
const bridge = () => window.notepelago;
const LOCAL = { layout: 'notepelago:layout', settings: 'notepelago:settings' };

function readLocal(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
function writeLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('Could not write to localStorage:', err);
  }
}

/** Null when nothing is saved. Throws when reading fails: a sound file must not be overwritten. */
export async function loadLayout() {
  if (!bridge()?.layout) return readLocal(LOCAL.layout);
  const r = await bridge().layout.get();
  if (!r?.ok) throw new Error(r?.message || 'The layout could not be read');
  return r.layout;
}

export async function saveLayout(layout) {
  if (!bridge()?.layout) return writeLocal(LOCAL.layout, layout);
  const r = await bridge().layout.set(layout);
  if (!r?.ok) console.warn('Could not save the layout:', r?.message);
}

export async function readSettings() {
  if (!bridge()?.settings) return readLocal(LOCAL.settings) || {};
  const { ok, ...values } = (await bridge().settings.get()) || {};
  return ok === false ? {} : values;
}

export async function writeSettings(patch) {
  if (!bridge()?.settings) return writeLocal(LOCAL.settings, { ...readLocal(LOCAL.settings), ...patch });
  const r = await bridge().settings.set(patch);
  if (!r?.ok) throw new Error(r?.message || 'The setting could not be saved');
}

/** Saves the language and reloads the interface. False when the user kept unsaved text instead. */
export async function changeLanguage(language, before) {
  await writeSettings({ language });
  if (!bridge()?.reload) {
    location.reload();
    return true;
  }
  if ((await bridge().reload()) === true) return true;
  await writeSettings({ language: before });
  return false;
}

/** The notes folder of the desktop app; undefined in a browser. */
export const notesFolder = () => bridge()?.folder;
