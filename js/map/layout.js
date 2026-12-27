// Persistent layout: an island and a house are placed once and never move by themselves.
//   { v: 1, islands: { topic: { x, z, reserve, r, main, seen } }, houses: { noteId: [u, v, topic, missingSince?] } }
// An island's radius grows in steps and never shrinks. House spots are stored relative to it (u, v): when the
// island grows, houses spread with it and keep their place relative to each other and the shore.

export const VERSION = 1;
const STEPS = [3, 5, 8, 12, 18, 27, 40, 60, 90, 135, 200, 300, 450, 700, 1100, 1700, 2600, 4000];
const GAP = 4.5;
const KEEP_DAYS = 90;      // the spot of a topic or note missing for this many days is freed
const MAX_R = 200;
const EDGE = 1.75;         // farthest a house can be from the island centre, in radii (terrain square in world.js)
export const LOOSE = 'loose';   // key of the island for notes without a topic

const round = (v, n) => Number(v.toFixed(n));

export const radiusFor = (count) => Math.min(MAX_R, round(3.05 * Math.sqrt(STEPS.find((s) => s >= count) ?? count), 4));

/** Fixed number derived from the topic key (FNV-1a), so an island always keeps its shape. */
export function seedOf(value) {
  let h = 2166136261;
  for (const c of value) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
}

const isNum = (v, limit) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Filters a layout read from disk: broken parts are dropped, sound parts stay. */
export function cleanLayout(raw) {
  const out = { v: VERSION, islands: Object.create(null), houses: Object.create(null) };
  if (!isObj(raw) || raw.v !== VERSION) return out;
  for (const [key, o] of Object.entries(isObj(raw.islands) ? raw.islands : {})) {
    if (!isObj(o) || !isNum(o.x, 1e4) || !isNum(o.z, 1e4) || !isNum(o.reserve, MAX_R * 2) || !isNum(o.r, MAX_R) || o.r < 1 || o.reserve < 1) continue;
    out.islands[key] = { x: o.x, z: o.z, reserve: o.reserve, r: o.r, main: typeof o.main === 'string' ? o.main : '', seen: typeof o.seen === 'string' ? o.seen : '' };
  }
  for (const [id, p] of Object.entries(isObj(raw.houses) ? raw.houses : {})) {
    if (Array.isArray(p) && isNum(p[0], EDGE) && isNum(p[1], EDGE) && typeof p[2] === 'string') {
      out.houses[id] = Number.isFinite(Date.parse(p[3])) ? [p[0], p[1], p[2], p[3]] : [p[0], p[1], p[2]];
    }
  }
  return out;
}

/**
 * Returns island positions; existing ones are left alone.
 * @param {{ key: string, count: number }[]} topics
 * @param {Record<string, Record<string, number>>} ties number of links between topics
 */
export function placeIslands(topics, ties, layout, today) {
  const old = cleanLayout(layout).islands;
  const alive = new Set(topics.map((t) => t.key));
  const day = (v) => Date.parse(v) / 86400000;
  const islands = Object.create(null);
  for (const [key, o] of Object.entries(old)) {
    if (alive.has(key) || !(day(today) - day(o.seen) > KEEP_DAYS)) islands[key] = { ...o };
  }
  const hits = (key, x, z, reserve) => Object.entries(islands)
    .some(([k, o]) => k !== key && Math.hypot((o.x - x) * 0.92, o.z - z) < o.reserve + reserve + GAP);

  for (const { key, count } of topics) {
    const o = islands[key];
    if (!o) continue;
    const r = Math.max(radiusFor(count), o.r);
    while (o.reserve < r * 1.12 && !hits(key, o.x, o.z, o.reserve + 0.4)) o.reserve = round(o.reserve + 0.4, 2);
    o.r = Math.max(o.r, Math.min(r, round(o.reserve / 1.12, 4)));
    o.seen = today;
  }

  const fresh = topics.filter((t) => !islands[t.key])
    .sort((a, b) => (a.key === LOOSE) - (b.key === LOOSE) || b.count - a.count || (a.key < b.key ? -1 : 1));
  for (const { key, count } of fresh) {
    const r = radiusFor(count);
    const reserve = Math.max(r * 1.22, 7.5);
    const turn = (seedOf(key) / 4294967296) * Math.PI * 2;
    const pulls = Object.entries(ties[key] || {}).filter(([k]) => islands[k]);
    let best = null;
    let bestCost = Infinity;
    for (let ring = 0; !(best && ring > bestCost + 30); ring += 2) {
      for (let q = 0; q < (ring ? 48 : 1); q += 1) {
        const a = turn + (q * Math.PI) / 24;
        const x = Math.cos(a) * ring * 1.25;
        const z = Math.sin(a) * ring * 1.02;
        if (hits(key, x, z, reserve)) continue;
        let cost = ring;
        if (key === LOOSE) cost += Math.max(0, z + reserve) * 3;      // the big island of loose notes stays at the back and hides nothing
        for (const [k, n] of pulls) cost += Math.min(6, n) * 0.045 * Math.hypot(islands[k].x - x, islands[k].z - z);
        if (cost < bestCost) {
          bestCost = cost;
          best = [x, z];
        }
      }
    }
    islands[key] = { x: round(best[0], 2), z: round(best[1], 2), reserve: round(reserve, 2), r, main: '', seen: today };
  }
  return islands;
}

const nameOf = (id) => id.slice(id.lastIndexOf('/') + 1);
const expired = (seen, today) => Boolean(seen) && Date.parse(today) - Date.parse(seen) > KEEP_DAYS * 86400000;

/**
 * House spots: existing ones stay; those of missing notes are kept for KEEP_DAYS (fourth field: the day it went missing).
 * A renamed note inherits its spot: a newly missing house on the same island with the same file name, or the only one left.
 * @returns {{ spots: Record<string, [number, number, string]>, kept: Record<string, [number, number, string, string]> }}
 */
export function inheritHouses(noteIdsByTopic, houses, today) {
  const spots = Object.create(null);
  const kept = Object.create(null);
  const lost = Object.create(null);
  const known = new Set([...noteIdsByTopic.values()].flat());
  for (const [id, p] of Object.entries(houses)) {
    if (known.has(id)) continue;
    if (!p[3]) (lost[p[2]] ??= []).push(id);
    if (!expired(p[3], today)) kept[id] = [p[0], p[1], p[2], p[3] || today];
  }
  for (const [topic, ids] of noteIdsByTopic) {
    const gone = lost[topic] ?? [];
    let fresh = [];
    const hand = (id, from) => {
      spots[id] = houses[from].slice(0, 3);
      gone.splice(gone.indexOf(from), 1);
      delete kept[from];
    };
    for (const id of ids) {
      if (houses[id]?.[2] === topic) spots[id] = houses[id].slice(0, 3);
      else fresh.push(id);
    }
    fresh = fresh.filter((id) => {
      const same = gone.filter((g) => nameOf(g) === nameOf(id));
      if (same.length !== 1) return true;
      hand(id, same[0]);
      return false;
    });
    if (fresh.length === 1 && gone.length === 1) hand(fresh[0], gone[0]);
  }
  return { spots, kept };
}
