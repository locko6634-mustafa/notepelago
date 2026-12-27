// The world: terrain, house spots, harbours, paths, ferry routes, fog. Pure computation, no drawing;
// runs in worker.js and is called directly by the node tests.
import { cleanLayout, inheritHouses, placeIslands, seedOf } from './layout.js';

export const CELL = 0.18;                 // step of the terrain grid
export const HOUSE_STRIDE = 4;            // x, y, z, turn
export const PLANT_STRIDE = 8;            // x, y, z, turn, sx, sy, sz, colour tone (0..1)
export const PLANTS = ['scrub', 'pine', 'cypress', 'rock', 'olive'];
export const SUN = (() => {
  const v = [-0.8, 0.5, -0.18];
  const l = Math.hypot(...v);
  return v.map((c) => c / l);
})();

// ---------------------------------------------------------------- randomness and noise
function random(seed) {
  let s = (seed % 2147483646) + 1;
  const next = () => (s = (s * 16807) % 2147483647) / 2147483647;
  next(); next(); next();
  return next;
}
const PERM = new Uint8Array(512);
{
  const rnd = random(20260);
  const a = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  for (let i = 0; i < 512; i += 1) PERM[i] = a[i & 255];
}
const GX = new Float64Array(16).map((_, i) => Math.cos((i * Math.PI) / 8));
const GY = new Float64Array(16).map((_, i) => Math.sin((i * Math.PI) / 8));

/** Smooth 2D noise, about −1..1. */
export function noise(x, y) {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  const px = x - X;
  const py = y - Y;
  const u = px * px * px * (px * (px * 6 - 15) + 10);
  const v = py * py * py * (py * (py * 6 - 15) + 10);
  const r0 = PERM[Y & 255];
  const r1 = PERM[(Y + 1) & 255];
  const g00 = PERM[(X & 255) + r0] & 15;
  const g10 = PERM[((X + 1) & 255) + r0] & 15;
  const g01 = PERM[(X & 255) + r1] & 15;
  const g11 = PERM[((X + 1) & 255) + r1] & 15;
  const a = GX[g00] * px + GY[g00] * py;
  const b = GX[g10] * (px - 1) + GY[g10] * py;
  const c = GX[g01] * px + GY[g01] * (py - 1);
  const d = GX[g11] * (px - 1) + GY[g11] * (py - 1);
  return 1.5 * (a + u * (b - a) + v * (c - a) + u * v * (a - b - c + d));
}
function layers(x, y, n) {
  let t = 0;
  let a = 0.5;
  for (let i = 0; i < n; i += 1) {
    t += a * noise(x, y);
    x = x * 2.03 + 17.1;
    y = y * 2.03 - 9.4;
    a *= 0.5;
  }
  return t;
}
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const ease = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** How forgotten a note is: 0 fresh, 1 very old. */
export const staleness = (age) => clamp(Math.log(1 + age / 15) / Math.log(1 + 190 / 15));

// ---------------------------------------------------------------- terrain
function shapeOf({ key, x, z, r }) {
  const seed = seedOf(key);
  const rnd = random(seed);
  const height = clamp(1.5 + r * 0.36, 2.6, 9) * (0.88 + rnd() * 0.3);
  const angle = rnd() * 3 - 1.5;
  return {
    key, x, z, r, seed, height, o: (seed % 997) / 7,
    stretch: 1.04 + rnd() * 0.24, ca: Math.cos(angle), sa: Math.sin(angle),
    bay: 0.6 + rnd() * 2, bayWidth: 0.38 + rnd() * 0.2, rock: 0.4 + rnd() * 0.9, dry: 0.12 + rnd() * 0.6,
  };
}

/** Height before levelling; 0 is the sea surface, −9 open sea. */
function rawHeight(a, x, z) {
  const dx = x - a.x;
  const dz = z - a.z;
  const r = a.r;
  const far = Math.hypot(dx, dz) / r;
  if (far > 2.3) return -9;
  let u = (dx * a.ca + dz * a.sa) / a.stretch;
  let v = (-dx * a.sa + dz * a.ca) * a.stretch;
  const f = 1.25 / r;
  u += r * 0.5 * layers(dx * f + a.o, dz * f, 4);
  v += r * 0.5 * layers(dx * f + a.o + 50, dz * f + 20, 4);
  const bx = dx - Math.cos(a.bay) * r * 0.95;
  const bz = dz - Math.sin(a.bay) * r * 0.95;
  const d = Math.hypot(u, v) / r + 0.6 * Math.exp((-(bx * bx + bz * bz) / (r * r * a.bayWidth * a.bayWidth)) * 1.6);
  const m = 1 - d;
  if (m < 0) return Math.max(-9, m * r * 0.42 - 9 * ease(1.45, 2.3, far));
  const f2 = 2.1 / r;
  const ridge = 1 - Math.abs(1.75 * layers(dx * f2 + a.o, dz * f2 + 7, 4));
  const rocky = clamp(0.55 + 1.3 * noise((dx / r) * 1.4 + a.o, (dz / r) * 1.4 + 3));
  return a.height * m ** 1.3 * (0.25 + 1.15 * ridge * ridge) + a.rock * rocky * ease(0, 0.05, m) + m * 0.9;
}

/** Interpolated height from the grid. The main thread uses it too (camera, picking). */
export function heightAt(a, x, z) {
  const u = clamp((x - a.x0) / CELL, 0, a.n - 0.001);
  const v = clamp((z - a.z0) / CELL, 0, a.n - 0.001);
  const i = u | 0;
  const j = v | 0;
  const p = u - i;
  const q = v - j;
  const w = a.n + 1;
  const k = j * w + i;
  return (a.h[k] * (1 - p) + a.h[k + 1] * p) * (1 - q) + (a.h[k + w] * (1 - p) + a.h[k + w + 1] * p) * q;
}
const slopeAt = (a, x, z, e = 0.5) => Math.hypot(
  heightAt(a, x + e, z) - heightAt(a, x - e, z), heightAt(a, x, z + e) - heightAt(a, x, z - e)) / (2 * e);

// ---------------------------------------------------------------- cheapest path (Dijkstra, binary heap)
function cheapestPath(w, h, from, to, cost) {
  const dist = new Float64Array(w * h).fill(Infinity);
  const prev = new Int32Array(w * h).fill(-1);
  const keys = [0];
  const cells = [from];
  dist[from] = 0;
  const swap = (i, j) => {
    [keys[i], keys[j]] = [keys[j], keys[i]];
    [cells[i], cells[j]] = [cells[j], cells[i]];
  };
  while (cells.length) {
    const c = keys[0];
    const k = cells[0];
    const lk = keys.pop();
    const lc = cells.pop();
    if (cells.length) {
      keys[0] = lk;
      cells[0] = lc;
      for (let i = 0; ;) {
        let m = 2 * i + 1;
        if (m >= cells.length) break;
        if (m + 1 < cells.length && keys[m + 1] < keys[m]) m += 1;
        if (keys[i] <= keys[m]) break;
        swap(i, m);
        i = m;
      }
    }
    if (k === to) break;
    if (c > dist[k]) continue;
    const x = k % w;
    const y = (k / w) | 0;
    for (let j = -1; j < 2; j += 1) {
      for (let i = -1; i < 2; i += 1) {
        if ((!i && !j) || x + i < 0 || y + j < 0 || x + i >= w || y + j >= h) continue;
        const q = k + j * w + i;
        const next = c + (i && j ? Math.SQRT2 : 1) * cost(k, q);
        if (next >= dist[q]) continue;
        dist[q] = next;
        prev[q] = k;
        keys.push(next);
        cells.push(q);
        for (let n = cells.length - 1; n;) {
          const p = (n - 1) >> 1;
          if (keys[p] <= keys[n]) break;
          swap(p, n);
          n = p;
        }
      }
    }
  }
  const out = [];
  for (let k = to; k >= 0; k = prev[k]) out.push(k);
  return out.reverse();
}

// ---------------------------------------------------------------- one island
const linear = (hex) => [1, 3, 5].map((i) => {
  const c = parseInt(hex.slice(i, i + 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const GROUND = Object.fromEntries(Object.entries({
  sand: '#d9c69a', meadow: '#94975a', scrub: '#5a6d3e', wood: '#35522f', dry: '#c0a45c', rock: '#b3a084', cliff: '#8a7c6c',
}).map(([k, v]) => [k, linear(v)]));

/**
 * @param {{ key, x, z, r, main: string, notes: { id: string, at: [number, number]|null }[], links: [string, string][] }} input
 * @param {(island, size: number) => Uint8Array|null} [drawMask] draws the path mask (OffscreenCanvas in the worker)
 */
export function buildIsland(input, drawMask = () => null) {
  const a = shapeOf(input);
  const half = a.r * 1.75;
  a.n = Math.ceil((2 * half) / CELL);
  a.size = a.n * CELL;
  a.x0 = a.x - a.size / 2;
  a.z0 = a.z - a.size / 2;
  const n = a.n;
  const w = n + 1;
  a.h = new Float32Array(w * w);
  a.top = -9;
  for (let j = 0; j <= n; j += 1) {
    for (let i = 0; i <= n; i += 1) {
      const h = rawHeight(a, a.x0 + i * CELL, a.z0 + j * CELL);
      a.h[j * w + i] = h;
      if (h > a.top) a.top = h;
    }
  }
  const houses = placeHouses(a, input);
  a.pier = findPier(a, houses.find((e) => e.id === input.main));
  flatten(a, houses);
  a.paths = drawPaths(a, houses, input);
  a.houses = houses;
  const mask = drawMask(a, clamp(Math.round(a.size * 11), 384, 1536));
  return {
    key: a.key, x: a.x, z: a.z, r: a.r, n, size: a.size, x0: a.x0, z0: a.z0, top: a.top, h: a.h, pier: a.pier,
    noteIds: houses.map((e) => e.id),
    houses: Float32Array.from(houses.flatMap((e) => [e.x, e.y, e.z, e.turn])),
    spots: Object.fromEntries(houses.map((e) => [e.id, [Number(((e.x - a.x) / a.r).toFixed(4)), Number(((e.z - a.z) / a.r).toFixed(4))]])),
    ground: buildGround(a),
    plants: growPlants(a, mask),
    mask,
  };
}

function placeHouses(a, { notes, main, links, kept = [] }) {
  const rnd = random(a.seed + 7);
  const spots = [];
  const tries = Math.min(Math.max(16000, notes.length * 14), a.r * a.r * 26);
  for (let t = 0; t < tries; t += 1) {
    const x = a.x + (rnd() * 2 - 1) * a.size * 0.5;
    const z = a.z + (rnd() * 2 - 1) * a.size * 0.5;
    const h = heightAt(a, x, z);
    if (h < 0.45 || h > a.top * 0.72) continue;
    const slope = slopeAt(a, x, z);
    if (slope > 0.62) continue;
    let dry = true;
    for (let q = 0; q < 8 && dry; q += 1) dry = heightAt(a, x + Math.cos(q * 0.785) * 1.15, z + Math.sin(q * 0.785) * 1.15) >= 0.3;
    if (dry) spots.push({ x, z, h, slope, free: Infinity });
  }
  const occupy = (p) => { for (const s of spots) s.free = Math.min(s.free, Math.hypot(p.x - s.x, p.z - s.z)); };
  const share = (d) => Number((d / a.r).toFixed(4));
  const choose = (near) => {
    let best = null;
    for (const gap of [1.75, 1.4, 1.1, 0.8]) {
      let low = Infinity;
      for (const s of spots) {
        if (s.free < gap) continue;
        const cost = near
          ? Math.hypot(s.x - near.x, s.z - near.z) * 0.38 + s.slope * 5 - (s.z - a.z) * 0.16 + rnd() * 6
          : -(s.z - a.z) * 0.9 + s.h * 2.4 + s.slope * 8;
        if (cost < low) {
          low = cost;
          best = s;
        }
      }
      if (best) break;
    }
    // full island: the widest gap
    best ??= spots.reduce((m, s) => (!m || s.free > m.free ? s : m), null) ?? { x: a.x, z: a.z };
    const p = { x: a.x + share(best.x - a.x) * a.r, z: a.z + share(best.z - a.z) * a.r };   // the rounded spot that is saved to disk
    occupy(p);
    return p;
  };

  const placed = new Map();
  for (const { id, at } of notes) {
    if (!at) continue;
    const p = { id, x: a.x + at[0] * a.r, z: a.z + at[1] * a.r };
    placed.set(id, p);
    occupy(p);
  }
  for (const [u, v] of kept) occupy({ x: a.x + u * a.r, z: a.z + v * a.r });      // keep the spot of a house that may come back
  const near = new Map();
  for (const [p, q] of links) {
    for (const [i, j] of [[p, q], [q, p]]) {
      if (!near.has(i)) near.set(i, []);
      near.get(i).push(j);
    }
  }
  const fresh = notes.filter((e) => !placed.has(e.id)).sort((p, q) => (q.id === main) - (p.id === main));
  for (const { id } of fresh) {
    const friend = (near.get(id) || []).find((i) => placed.has(i));
    const anchor = placed.get(friend) ?? placed.get(main) ?? placed.values().next().value ?? null;
    placed.set(id, { id, ...choose(anchor) });
  }
  return notes.map(({ id }) => ({ ...placed.get(id), main: id === main }));
}

/** Deep water closest to the main house: the pier reaches out there. */
function findPier(a, main) {
  let best = null;
  let low = Infinity;
  for (let t = 0; t < 96; t += 1) {
    const c = Math.cos((t * Math.PI) / 48);
    const d = Math.sin((t * Math.PI) / 48);
    let shore = 0;
    for (let r = 0.5; r < a.r * 2.6; r += 0.2) {
      const h = heightAt(a, main.x + c * r, main.z + d * r);
      if (h > 0.12) shore = 0;
      else if (!shore) shore = r;
      if (shore && h < -0.75) {
        const cost = r + (d < -0.2 ? 6 : 0);
        if (cost < low) {
          low = cost;
          best = { x: main.x + c * shore, z: main.z + d * shore, c, d, length: clamp(r - shore + 0.8, 1.6, 4.5) };
        }
        break;
      }
    }
  }
  best ??= { x: a.x + a.r, z: a.z, c: 1, d: 0, length: 2 };
  best.endX = best.x + best.c * (best.length + 1);
  best.endZ = best.z + best.d * (best.length + 1);
  return best;
}

/** Levels the ground under houses; blended by weight so neighbours do not spoil each other's base. */
function flatten(a, houses) {
  const w = a.n + 1;
  const sum = new Map();
  for (const e of houses) {
    const h0 = Math.max(0.4, heightAt(a, e.x, e.z));
    const radius = e.main ? 2.3 : 1.55;
    const ci = (e.x - a.x0) / CELL;
    const cj = (e.z - a.z0) / CELL;
    const k = Math.ceil(radius / CELL);
    for (let j = Math.max(0, Math.floor(cj - k)); j <= Math.min(a.n, cj + k); j += 1) {
      for (let i = Math.max(0, Math.floor(ci - k)); i <= Math.min(a.n, ci + k); i += 1) {
        const t = 1 - ease(radius * 0.56, radius, Math.hypot(i - ci, j - cj) * CELL);
        if (t <= 0) continue;
        const s = sum.get(j * w + i) ?? [0, 0, 0];
        const g = t ** 4;
        s[0] += g * h0;
        s[1] += g;
        s[2] = Math.max(s[2], t);
        sum.set(j * w + i, s);
      }
    }
  }
  for (const [k, [num, den, t]] of sum) if (den > 0) a.h[k] += (num / den - a.h[k]) * t;
  for (const e of houses) {
    e.y = heightAt(a, e.x, e.z);
    e.turn = noise(e.x * 3.3, e.z * 3.3) * 1.1
      + Math.atan2(clamp(heightAt(a, e.x - 1.6, e.z) - heightAt(a, e.x + 1.6, e.z), -0.6, 0.6), 1.2);
  }
}

/** Paths: every house connects once to its nearest linked neighbour; shared stretches merge by themselves. */
const MANY = 150;          // crowded islands get no long paths: they clutter the view and take long to compute
const LONG_PATH = 14;
function drawPaths(a, houses, { links, main }) {
  const S = 3;
  const w = Math.floor(a.n / S) + 1;
  const used = new Uint8Array(w * w);
  const h = new Float32Array(w * w);
  for (let k = 0; k < w * w; k += 1) h[k] = a.h[((k / w) | 0) * S * (a.n + 1) + (k % w) * S];
  const cell = (p) => clamp(Math.round((p.z - a.z0) / CELL / S), 0, w - 1) * w + clamp(Math.round((p.x - a.x0) / CELL / S), 0, w - 1);
  const cost = (k, q) => (1 + Math.min(12, ((Math.abs(h[q] - h[k]) / (S * CELL)) * 3.2) ** 2)) * (used[q] ? 0.35 : 1) + (h[q] < 0.12 ? 25 : 0);
  const paths = [];
  const add = (p, q, wide) => {
    const cells = cheapestPath(w, w, cell(p), cell(q), cost);
    for (const k of cells) used[k] = 1;
    const pts = cells.map((k) => [a.x0 + (k % w) * S * CELL, a.z0 + ((k / w) | 0) * S * CELL]);
    pts[0] = [p.x, p.z];
    pts[Math.max(1, pts.length - 1)] = [q.x, q.z];
    paths.push({ pts, wide });
  };
  const byId = new Map(houses.map((e) => [e.id, e]));
  add(byId.get(main), a.pier, true);
  const near = new Map();
  for (const [p, q] of links) {
    for (const [i, j] of [[p, q], [q, p]]) {
      if (!near.has(i)) near.set(i, []);
      near.get(i).push(byId.get(j));
    }
  }
  for (const e of houses) {
    if (e.main) continue;
    const to = (near.get(e.id) || []).reduce((m, o) => {
      const d = Math.hypot(o.x - e.x, o.z - e.z);
      return !m || d < m.d ? { o, d } : m;
    }, null);
    if (to && (to.d < LONG_PATH || houses.length < MANY)) add(e, to.o, false);
  }
  return paths;
}

/** Drawing data: visible vertices only, two levels of detail (near: full grid, far: every third cell). */
function buildGround(a) {
  const n = a.n;
  const w = n + 1;
  const H = a.h;
  const FLOOR = -0.3;
  const slot = new Int32Array(w * w).fill(-1);
  let count = 0;
  const use = (k) => { if (slot[k] < 0) slot[k] = count++; };
  const cells = (step) => {
    const out = [];
    for (let j = 0; j + step <= n; j += step) {
      for (let i = 0; i + step <= n; i += step) {
        const k = j * w + i;
        const r = k + step;
        const d = k + step * w;
        const e = d + step;
        if (Math.max(H[k], H[r], H[d], H[e]) < FLOOR) continue;
        use(k); use(r); use(d); use(e);
        if ((i / step + j / step) % 2) out.push(k, d, r, r, d, e);
        else out.push(k, d, e, k, e, r);
      }
    }
    return out;
  };
  const near = cells(1);
  const far = cells(3);
  const Index = count > 65535 ? Uint32Array : Uint16Array;
  const position = new Float32Array(count * 3);
  const normal = new Int16Array(count * 3);
  const color = new Uint16Array(count * 3);
  const c = [0, 0, 0];
  const mix = (to, t) => { for (let i = 0; i < 3; i += 1) c[i] += (to[i] - c[i]) * t; };
  const o = a.o * 0.41;
  for (let j = 0; j <= n; j += 1) {
    const u1 = Math.max(0, j - 1) * w;
    const d1 = Math.min(n, j + 1) * w;
    const u5 = Math.max(0, j - 5) * w;
    const d5 = Math.min(n, j + 5) * w;
    const u12 = Math.max(0, j - 12) * w;
    const d12 = Math.min(n, j + 12) * w;
    for (let i = 0; i <= n; i += 1) {
      const k = j * w + i;
      const s = slot[k] * 3;
      if (s < 0) continue;
      const x = a.x0 + i * CELL;
      const z = a.z0 + j * CELL;
      const h = H[k];
      const row = j * w;
      const dx = (H[row + Math.min(n, i + 1)] - H[row + Math.max(0, i - 1)]) / (2 * CELL);
      const dz = (H[d1 + i] - H[u1 + i]) / (2 * CELL);
      const slope = Math.hypot(dx, dz);
      const q = 32767 / Math.sqrt(1 + slope * slope);
      position[s] = x; position[s + 1] = h; position[s + 2] = z;
      normal[s] = -dx * q; normal[s + 1] = q; normal[s + 2] = -dz * q;
      const around = (H[row + Math.min(n, i + 5)] + H[row + Math.max(0, i - 5)] + H[d5 + i] + H[u5 + i]
        + H[row + Math.min(n, i + 12)] + H[row + Math.max(0, i - 12)] + H[d12 + i] + H[u12 + i]) / 8 - h;
      const wet = noise(x * 0.13 + o, z * 0.13) + 0.5 * noise(x * 0.4, z * 0.4 + o) - a.dry + 0.35;
      for (let t = 0; t < 3; t += 1) c[t] = GROUND.meadow[t];
      mix(GROUND.scrub, ease(0, 0.5, wet));
      mix(GROUND.wood, ease(0.45, 1, wet));
      mix(GROUND.dry, ease(0.05, -0.55, wet));
      mix(GROUND.rock, ease(0.62, 1.05, slope + noise(x * 0.7, z * 0.7) * 0.25));
      mix(GROUND.cliff, ease(1.3, 2.6, slope) * 0.7);
      mix(GROUND.sand, ease(0.42, 0.12, h + noise(x * 0.5, z * 0.5) * 0.15) * ease(1.1, 0.5, slope));
      const light = (h < 0.06 ? 0.72 : 1) * clamp(1 - around * 0.55, 0.45, 1.12);
      for (let t = 0; t < 3; t += 1) color[s + t] = Math.min(65535, c[t] * light * 65535);
    }
  }
  const pack = (list) => Index.from(list, (k) => slot[k]);
  return { position, normal, color, near: pack(near), far: pack(far) };
}

/** Plants. Every try draws the same number of random values, so a new house only changes its own surroundings. */
function growPlants(a, mask) {
  const rnd = random(a.seed + 3);
  const out = PLANTS.map(() => []);
  const side = mask ? Math.sqrt(mask.length) : 0;
  const onPath = (x, z) => (mask
    ? mask[clamp(((z - a.z0) / a.size) * side | 0, 0, side - 1) * side + clamp(((x - a.x0) / a.size) * side | 0, 0, side - 1)] / 255 : 0);
  const put = (type, x, h, z, s, r) => out[type].push(x, h - 0.04, z, r[0] * Math.PI * 2, s * (0.85 + r[1] * 0.3), s * (0.85 + r[2] * 0.35), s, r[3]);
  const total = Math.min(9000, Math.round(a.r * a.r * 17));
  const r = new Float64Array(8);
  for (let t = 0; t < total; t += 1) {
    const x = a.x + (rnd() * 2 - 1) * a.size * 0.48;
    const z = a.z + (rnd() * 2 - 1) * a.size * 0.48;
    for (let i = 0; i < 8; i += 1) r[i] = rnd();
    const h = heightAt(a, x, z);
    if (h < -0.08) continue;
    const slope = slopeAt(a, x, z, 0.3);
    if (h < 0.35) {
      if (r[4] < 0.1 + slope * 0.2) put(3, x, h, z, 0.4 + r[5] * 1.1, r);
      continue;
    }
    if (onPath(x, z) > 0.1 || a.houses.some((e) => Math.hypot(e.x - x, e.z - z) < (e.main ? 1.45 : 1))) continue;
    const green = noise(x * 0.16 + a.o * 0.3, z * 0.16) + 0.45 * noise(x * 0.5, z * 0.5) - a.dry * 0.7 + 0.33;
    if (slope > 1.5) {
      if (r[4] < 0.12) put(3, x, h, z, 0.5 + r[5] * 1.2, r);
    } else if (green > 0.12 && r[4] < 0.75 && slope < 1.1) put(1, x, h, z, 0.55 + r[5] * 0.55, r);
    else if (slope < 0.55 && r[6] < 0.13) put(4, x, h, z, 0.6 + r[5] * 0.4, r);
    else if (r[6] < 0.45 + green * 0.5) put(0, x, h, z, 0.28 + r[5] * r[7] * 0.75, r);
    else if (slope < 0.5 && r[7] < 0.09) put(2, x, h, z, 0.6 + r[5] * 0.45, r);
  }
  // cypresses next to houses: placed from the position of the house itself
  for (const e of a.houses) {
    const own = random(Math.round(Math.abs(e.x * 811 + e.z * 1973)) + a.seed);
    for (let i = 0; i < 8; i += 1) r[i] = own();
    if (r[4] > 0.4) continue;
    const x = e.x + Math.cos(r[6] * 7) * 1.05;
    const z = e.z + Math.sin(r[6] * 7) * 1.05;
    const h = heightAt(a, x, z);
    if (h > 0.4 && onPath(x, z) < 0.15 && !a.houses.some((o) => o !== e && Math.hypot(o.x - x, o.z - z) < 0.8)) put(2, x, h, z, 0.6 + r[5] * 0.4, r);
  }
  return out.map((l) => Float32Array.from(l));
}

// ---------------------------------------------------------------- noise texture
/**
 * 256×256 tileable RGBA texture. R: layered noise, G/B: its slope (wave and bump normals),
 * A: threshold pattern repeating every 64×64 with unlike neighbours (fog sampling, banding).
 */
export function buildNoiseTile() {
  const N = 256;
  const f = new Float32Array(N * N);
  const wrapped = (x, y, period) => {
    const u = (x / N) * period;
    const v = (y / N) * period;
    const at = (p, q) => noise(p + period * 3.7, q + period * 1.3);
    const s = u / period;
    const t = v / period;
    return (at(u, v) * (1 - s) + at(u - period, v) * s) * (1 - t) + (at(u, v - period) * (1 - s) + at(u - period, v - period) * s) * t;
  };
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      f[y * N + x] = wrapped(x, y, 5) * 0.5 + wrapped(x, y, 11) * 0.3 + wrapped(x, y, 23) * 0.18 + wrapped(x, y, 47) * 0.1;
    }
  }
  const M = 64;
  const rnd = random(77);
  let tile = Float32Array.from({ length: M * M }, rnd);
  for (let pass = 0; pass < 4; pass += 1) {
    // subtract the local mean, then spread the values evenly over 0..1 by rank
    const sharp = tile.map((v, k) => {
      let sum = 0;
      let weight = 0;
      for (let j = -2; j <= 2; j += 1) {
        for (let i = -2; i <= 2; i += 1) {
          const w = Math.exp(-(i * i + j * j) / 2.2);
          sum += w * tile[(((k / M) | 0) + j + M) % M * M + ((k % M) + i + M) % M];
          weight += w;
        }
      }
      return v - sum / weight;
    });
    const rank = Uint32Array.from(sharp.keys()).sort((a, b) => sharp[a] - sharp[b]);
    tile = new Float32Array(M * M);
    rank.forEach((k, i) => { tile[k] = i / (M * M); });
  }
  const at = (x, y) => f[((y + N) % N) * N + ((x + N) % N)];
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      const k = (y * N + x) * 4;
      data[k] = clamp(128 + at(x, y) * 150, 0, 255);
      data[k + 1] = clamp(128 + (at(x + 1, y) - at(x - 1, y)) * 900, 0, 255);
      data[k + 2] = clamp(128 + (at(x, y + 1) - at(x, y - 1)) * 900, 0, 255);
      data[k + 3] = tile[(y % M) * M + (x % M)] * 256;
    }
  }
  return { data, size: N };
}

// ---------------------------------------------------------------- the whole world
/** Side of the square sea around the islands; grows in steps so small additions do not rebuild everything. */
export function worldSize(islands) {
  const far = Math.max(...islands.map((a) => Math.max(Math.abs(a.x), Math.abs(a.z)) + Math.max(a.reserve, a.r * 1.75)));
  return Math.max(280, Math.ceil((2 * far + 60) / 40) * 40);
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
function half(v) {
  f32[0] = v;
  const x = u32[0];
  const e = ((x >>> 23) & 255) - 112;
  return ((x >>> 16) & 0x8000) | (e <= 0 ? 0 : (e << 10) | ((x >>> 13) & 0x3ff));
}

/** Sea texture (half float RG): height of the sea bed and the shadow islands cast on the water. */
export function buildSea(shapes, B) {
  const N = clamp(Math.ceil(B / 0.42), 512, 1100);
  const c = B / N;
  const H = new Float32Array(N * N).fill(-9);
  for (const a of shapes) {
    const lim = a.r * 2.3;
    const i0 = Math.max(0, Math.floor((a.x - lim + B / 2) / c));
    const i1 = Math.min(N - 1, Math.ceil((a.x + lim + B / 2) / c));
    const j0 = Math.max(0, Math.floor((a.z - lim + B / 2) / c));
    const j1 = Math.min(N - 1, Math.ceil((a.z + lim + B / 2) / c));
    for (let j = j0; j <= j1; j += 1) {
      for (let i = i0; i <= i1; i += 1) {
        const h = rawHeight(a, (i + 0.5) * c - B / 2, (j + 0.5) * c - B / 2);
        if (h > H[j * N + i]) H[j * N + i] = h;
      }
    }
  }
  const flat = Math.hypot(SUN[0], SUN[2]);
  const gx = SUN[0] / flat;
  const gz = SUN[2] / flat;
  const rise = SUN[1] / flat;
  const data = new Uint16Array(N * N * 2);
  const one = half(1);
  for (let j = 0; j < N; j += 1) {
    for (let i = 0; i < N; i += 1) {
      const k = j * N + i;
      let light = 1;
      if (H[k] > -8.9 && H[k] < 0.4) {
        for (let t = 1.5; t < 34 && light > 0; t += 1.2) {
          const x = (i + (gx * t) / c) | 0;
          const y = (j + (gz * t) / c) | 0;
          if (x < 0 || y < 0 || x >= N || y >= N) break;
          light = Math.min(light, clamp(1 - (H[y * N + x] - t * rise) * (9 / (t + 3))));
        }
      }
      data[k * 2] = half(H[k]);
      data[k * 2 + 1] = light === 1 ? one : half(light);
    }
  }
  return { data, size: N };
}

/** Ferry routes: the strongest tie of every island (the strongest two when there are few islands). */
export function buildRoutes(shapes, piers, ties, B) {
  const w = 140;
  const c = B / w;
  const depth = new Float32Array(w * w).fill(-9);
  for (const a of shapes) {
    for (let k = 0; k < w * w; k += 1) {
      const x = ((k % w) + 0.5) * c - B / 2;
      const z = (((k / w) | 0) + 0.5) * c - B / 2;
      if (Math.abs(x - a.x) < a.r * 2.3 && Math.abs(z - a.z) < a.r * 2.3) depth[k] = Math.max(depth[k], rawHeight(a, x, z));
    }
  }
  const pairs = new Map();
  for (const p of Object.keys(ties)) for (const q of Object.keys(ties[p])) if (p < q && piers.has(p) && piers.has(q)) pairs.set(`${p}\n${q}`, { p, q, count: ties[p][q] });
  const chosen = new Set();
  for (const { key } of shapes) {
    [...pairs.values()].filter((r) => r.p === key || r.q === key).sort((a, b) => b.count - a.count || (a.p + a.q < b.p + b.q ? -1 : 1))
      .slice(0, shapes.length > 12 ? 1 : 2).forEach((r) => r.count > 1 && chosen.add(r));
  }
  const cell = (x, z) => clamp(Math.floor((z + B / 2) / c), 0, w - 1) * w + clamp(Math.floor((x + B / 2) / c), 0, w - 1);
  return [...chosen].map(({ p, q, count }) => {
    const a = piers.get(p);
    const b = piers.get(q);
    let pts = cheapestPath(w, w, cell(a.endX, a.endZ), cell(b.endX, b.endZ), (_, k) => (depth[k] > -0.4 ? 60 : depth[k] > -2.2 ? 2.2 : 1))
      .map((k) => [((k % w) + 0.5) * c - B / 2, (((k / w) | 0) + 0.5) * c - B / 2]);
    if (pts.length < 2) pts = [[0, 0], [0, 0]];
    pts[0] = [a.endX, a.endZ];
    pts[pts.length - 1] = [b.endX, b.endZ];
    for (let t = 0; t < 14; t += 1) {
      pts = pts.map((v, i) => (i && i < pts.length - 1
        ? [(pts[i - 1][0] + v[0] * 2 + pts[i + 1][0]) / 4, (pts[i - 1][1] + v[1] * 2 + pts[i + 1][1]) / 4] : v));
    }
    return { from: p, to: q, count, points: Float32Array.from(pts.flat()) };
  });
}

/** Fog texture: settles over notes nobody has touched for a long time. */
export function buildFog(houses, islands, B) {
  const N = 200;
  const c = B / N;
  const sum = new Float32Array(N * N);
  const weight = new Float32Array(N * N);
  const add = (x, z, stale, reach, sigma, w) => {
    const f = stale ** 1.9;
    const q = 1 / (2 * sigma * sigma);
    const i1 = Math.min(N, (x + reach + B / 2) / c);
    const j1 = Math.min(N, (z + reach + B / 2) / c);
    for (let j = Math.max(0, ((z - reach + B / 2) / c) | 0); j < j1; j += 1) {
      for (let i = Math.max(0, ((x - reach + B / 2) / c) | 0); i < i1; i += 1) {
        const dx = (i + 0.5) * c - B / 2 - x;
        const dz = (j + 0.5) * c - B / 2 - z;
        const g = w * Math.exp(-(dx * dx + dz * dz) * q);
        sum[j * N + i] += g * f;
        weight[j * N + i] += g;
      }
    }
  };
  for (const e of houses) add(e.x, e.z, staleness(e.age), 15, 5, 1);
  for (const a of islands) add(a.x - a.r * 0.12, a.z, staleness(a.middle), a.r * 2.2, a.r * 0.62, 3.2);
  const data = new Uint8Array(N * N);
  for (let k = 0; k < N * N; k += 1) data[k] = 255 * clamp(sum[k] / (weight[k] + 0.55));
  return { data, size: N };
}

/**
 * Stateful builder: recomputes only the islands whose signature changed.
 * input: { today, layout, topics: [{ key, middle, notes: [{ id, age, links }] }], links: [[id, id]] }
 */
export function createWorld({ drawMask, onIsland = () => {} } = {}) {
  const cache = new Map();       // topic → { sign, spots, pier, at }
  let seaSign = '';
  let routeSign = '';
  return function build({ today, layout, topics, links }) {
    const clean = cleanLayout(layout);
    const topicOf = new Map(topics.flatMap((t) => t.notes.map((n) => [n.id, t.key])));
    const inner = new Map(topics.map((t) => [t.key, []]));
    const ties = Object.create(null);
    for (const [p, q] of links) {
      const a = topicOf.get(p);
      const b = topicOf.get(q);
      if (!a || !b) continue;
      if (a === b) inner.get(a).push([p, q]);
      else for (const [i, j] of [[a, b], [b, a]]) (ties[i] ??= Object.create(null))[j] = (ties[i][j] || 0) + 1;
    }
    const islands = placeIslands(topics.map((t) => ({ key: t.key, count: t.notes.length })), ties, clean, today);
    const { spots, kept } = inheritHouses(new Map(topics.map((t) => [t.key, t.notes.map((n) => n.id)])), clean.houses, today);

    const houses = kept;
    const built = [];
    for (const t of topics) {
      const o = islands[t.key];
      if (!t.notes.some((n) => n.id === o.main)) {
        o.main = t.notes.reduce((m, n) => (n.links > m.links || (n.links === m.links && n.id < m.id) ? n : m)).id;
      }
      const input = {
        key: t.key, x: o.x, z: o.z, r: o.r, main: o.main,
        notes: t.notes.map((n) => ({ id: n.id, at: spots[n.id] ? [spots[n.id][0], spots[n.id][1]] : null })).sort((a, b) => (a.id < b.id ? -1 : 1)),
        kept: Object.values(kept).filter((p) => p[2] === t.key && p.length > 3).map((p) => [p[0], p[1]]),
        links: inner.get(t.key).sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1)),
      };
      const settled = (at) => JSON.stringify([o.x, o.z, o.r, o.main, input.notes.map((n) => [n.id, at(n)]), input.links]);
      let hit = cache.get(t.key);
      if (!hit || hit.sign !== settled((n) => n.at)) {
        const island = buildIsland(input, drawMask);
        hit = {
          sign: settled((n) => island.spots[n.id]),
          spots: island.spots,
          pier: island.pier,
          at: new Map(island.noteIds.map((id, i) => [id, [island.houses[i * HOUSE_STRIDE], island.houses[i * HOUSE_STRIDE + 2]]])),
        };
        cache.set(t.key, hit);
        onIsland(island);
      }
      for (const [id, p] of Object.entries(hit.spots)) houses[id] = [...p, t.key];
      built.push({ topic: t, place: o, hit });
    }
    const gone = [...cache.keys()].filter((k) => !topicOf.size || !topics.some((t) => t.key === k));
    for (const k of gone) cache.delete(k);

    const B = worldSize(topics.map((t) => islands[t.key]));
    const shapes = topics.map((t) => shapeOf({ key: t.key, ...islands[t.key] }));
    const result = { gone, size: B, layout: { v: 1, islands, houses }, sea: null, routes: null };
    const sign = JSON.stringify([B, shapes.map((s) => [s.key, s.x, s.z, s.r])]);
    if (sign !== seaSign) result.sea = buildSea(shapes, B);
    const piers = new Map(built.map((b) => [b.topic.key, b.hit.pier]));
    const rSign = sign + JSON.stringify([ties, [...piers]]);
    if (rSign !== routeSign) result.routes = buildRoutes(shapes, piers, ties, B);
    seaSign = sign;
    routeSign = rSign;
    result.fog = buildFog(
      built.flatMap(({ topic, hit }) => topic.notes.map((n) => {
        const [x, z] = hit.at.get(n.id);
        return { x, z, age: n.age ?? topic.middle };
      })),
      built.map(({ topic, place }) => ({ x: place.x, z: place.z, r: place.r, middle: topic.middle })), B);
    return result;
  };
}
