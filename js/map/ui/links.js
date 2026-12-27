// Wikilink target → file path. No DOM.

/** Tried in order: full path, path relative to the note, file name, title. Includes records; null if nothing matches. */
export function createResolver(model) {
  let byId = null;
  let byName = null;

  function build() {
    byId = new Map();
    byName = new Map();
    const pages = [...model.notes, ...model.records];
    const add = (name, path) => {
      if (!byName.has(name)) byName.set(name, path);
    };
    for (const p of pages) {
      byId.set(p.id.toLowerCase(), p.path);
      add(p.id.split('/').pop().toLowerCase(), p.path);
    }
    for (const p of pages) add(p.title.toLowerCase(), p.path);
  }

  return (target, from) => {
    const wanted = String(target ?? '').trim().replace(/\.md$/i, '').replace(/^\/+/, '').toLowerCase();
    if (!wanted) return null;
    if (!byId) build();
    const near = String(from ?? '').toLowerCase().split('/').slice(0, -1);
    for (const step of wanted.split('/')) {
      if (step === '..') near.pop();
      else if (step && step !== '.') near.push(step);
    }
    return byId.get(wanted) ?? byId.get(near.join('/')) ?? byName.get(wanted.split('/').pop()) ?? null;
  };
}
