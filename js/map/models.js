// Models of the map: houses, plants, ferry, sailing boat, pier. All built in code, no texture files.
// Geometries are non-indexed: position, normal, color (linear); houses also have glow (1 = lit window).
// Y is up, the base is y = 0, the front faces +Z. Baked shading lives in the vertex colours.
import * as THREE from '../../vendor/three.js';

const { PI, abs, cos, hypot, max, min, sin } = Math;
const HALF_PI = PI / 2;

const linear = (hex) => new THREE.Color(hex).toArray();
const PAINT = {
  wall: linear('#f2ece0'),
  wallWarm: linear('#e8dac4'),
  trim: linear('#d3c1a6'),
  stone: linear('#a89880'),
  stoneDark: linear('#85776a'),
  tile: linear('#b8583a'),
  blue: linear('#2f6f86'),
  green: linear('#4a7768'),
  wood: linear('#74503a'),
  woodDark: linear('#4d382b'),
  glass: linear('#35525c'),
  dome: linear('#3f7f8c'),
  leaf: linear('#5f7a3a'),
  flower: linear('#c2447a'),
  pot: linear('#b5674a'),
};

// ---------------------------------------------------------------- small helpers
const clamp = (x, a = 0, b = 1) => min(b, max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const tint = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const blend = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => {
  const l = hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Seeded randomness: a model looks the same on every start. */
function random(seed) {
  let s = (seed * 7919) % 2147483646 + 1;
  const next = () => (s = (s * 16807) % 2147483647) / 2147483647;
  next(); next();
  return next;
}

/** Smooth 3D wave; shared corners get the same value, so surfaces do not tear. About −1..1. */
const wobble = (x, y, z, o) => (
  sin(x * 1.9 + o) * cos(z * 2.3 - o * 1.7) + sin(y * 2.7 + o * 2.1 + x) * 0.8
  + sin(z * 4.1 + y * 3.3 + o) * cos(x * 4.7 - o) * 0.6) / 2.1;

// ---------------------------------------------------------------- part builder
class Builder {
  constructor(seed = 1) {
    this.rnd = random(seed);
    this.position = [];
    this.normal = [];
    this.color = [];
    this.glow = [];
    this.frame = { x: 0, y: 0, z: 0, c: 1, s: 0 };
  }

  /** Moves everything drawn inside and turns it around the vertical axis. */
  within(x, y, z, angle, draw) {
    const f = this.frame;
    const c = cos(angle);
    const s = sin(angle);
    this.frame = {
      x: f.x + x * f.c + z * f.s, y: f.y + y, z: f.z - x * f.s + z * f.c,
      c: f.c * c - f.s * s, s: f.s * c + f.c * s,
    };
    draw();
    this.frame = f;
  }

  /** colors: one colour or one per corner; without normals the face is flat shaded. */
  tri(a, b, c, colors, normals, glow = 0) {
    const f = this.frame;
    const flat = normals ? null : unit(cross(sub(b, a), sub(c, a)));
    const many = Array.isArray(colors[0]);
    [a, b, c].forEach((p, i) => {
      const n = normals ? normals[i] : flat;
      this.position.push(f.x + p[0] * f.c + p[2] * f.s, f.y + p[1], f.z - p[0] * f.s + p[2] * f.c);
      this.normal.push(n[0] * f.c + n[2] * f.s, n[1], -n[0] * f.s + n[2] * f.c);
      this.color.push(...(many ? colors[i] : colors));
      this.glow.push(glow);
    });
  }

  quad(a, b, c, d, colors, normals, glow = 0) {
    const many = Array.isArray(colors[0]);
    const pick = (list, i, j, k) => [list[i], list[j], list[k]];
    this.tri(a, b, c, many ? pick(colors, 0, 1, 2) : colors, normals && pick(normals, 0, 1, 2), glow);
    this.tri(a, c, d, many ? pick(colors, 0, 2, 3) : colors, normals && pick(normals, 0, 2, 3), glow);
  }

  /** Box standing on y. faces: f front, k back, l left, r right, t top, b bottom. lo/hi: shade of the lower and upper corners. */
  box(x, y, z, w, h, d, color, { faces = 'fklrt', lo = 0.86, hi = 1, taper = 1, glow = 0 } = {}) {
    const p = (i, j, k) => {
      const t = j ? taper : 1;
      return [x + (i * w * t) / 2, y + j * h, z + (k * d * t) / 2];
    };
    const a = tint(color, lo);
    const b = tint(color, hi);
    const side = [a, a, b, b];
    if (faces.includes('f')) this.quad(p(-1, 0, 1), p(1, 0, 1), p(1, 1, 1), p(-1, 1, 1), side, null, glow);
    if (faces.includes('k')) this.quad(p(1, 0, -1), p(-1, 0, -1), p(-1, 1, -1), p(1, 1, -1), side, null, glow);
    if (faces.includes('l')) this.quad(p(-1, 0, -1), p(-1, 0, 1), p(-1, 1, 1), p(-1, 1, -1), side, null, glow);
    if (faces.includes('r')) this.quad(p(1, 0, 1), p(1, 0, -1), p(1, 1, -1), p(1, 1, 1), side, null, glow);
    if (faces.includes('t')) this.quad(p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1), b);
    if (faces.includes('b')) this.quad(p(-1, 0, -1), p(1, 0, -1), p(1, 0, 1), p(-1, 0, 1), tint(color, lo * 0.7));
  }

  /** Tapering, smooth shaded tube between two points: trunk, branch, mast. */
  tube(a, b, ra, rb, sides, color, colorEnd = color) {
    const axis = unit(sub(b, a));
    const u = unit(cross(axis, abs(axis[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const v = cross(axis, u);
    const ring = (o, r, i) => {
      const t = (i / sides) * 2 * PI;
      const n = [0, 1, 2].map((k) => u[k] * cos(t) + v[k] * sin(t));
      return [[o[0] + n[0] * r, o[1] + n[1] * r, o[2] + n[2] * r], n];
    };
    for (let i = 0; i < sides; i += 1) {
      const [p0, n0] = ring(a, ra, i);
      const [p1, n1] = ring(a, ra, i + 1);
      if (rb <= 0) {
        this.tri(p0, p1, b, [color, color, colorEnd], [n0, n1, unit([0, 1, 2].map((k) => n0[k] + n1[k]))]);
        continue;
      }
      const [q0] = ring(b, rb, i);
      const [q1] = ring(b, rb, i + 1);
      this.quad(p0, p1, q1, q0, [color, color, colorEnd, colorEnd], [n0, n1, n1, n0]);
    }
  }

  /** Surface of revolution around the vertical axis. rings: [radius, y, colour]. */
  lathe(x, z, sides, rings, smooth = true) {
    const at = (r, y, i) => [x + sin((i / sides) * 2 * PI) * r, y, z + cos((i / sides) * 2 * PI) * r];
    const slope = rings.map((_, j) => {
      const a = rings[max(0, j - 1)];
      const b = rings[min(rings.length - 1, j + 1)];
      return [b[1] - a[1], a[0] - b[0]];
    });
    const normal = (j, i) => {
      const t = (i / sides) * 2 * PI;
      return unit([sin(t) * slope[j][0], slope[j][1], cos(t) * slope[j][0]]);
    };
    for (let j = 0; j + 1 < rings.length; j += 1) {
      const [r0, y0, c0] = rings[j];
      const [r1, y1, c1] = rings[j + 1];
      for (let i = 0; i < sides; i += 1) {
        const n = smooth ? [normal(j, i), normal(j, i + 1), normal(j + 1, i + 1), normal(j + 1, i)] : null;
        const [a, b, c, d] = [at(r0, y0, i), at(r0, y0, i + 1), at(r1, y1, i + 1), at(r1, y1, i)];
        if (r1 < 1e-4) this.tri(a, b, c, [c0, c0, c1], n && [n[0], n[1], [0, 1, 0]]);
        else if (r0 < 1e-4) this.tri(a, c, d, [c0, c1, c1], n && [n[0], n[2], n[3]]);
        else this.quad(a, b, c, d, [c0, c0, c1, c1], n);
      }
    }
  }

  build({ withGlow = false } = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    if (withGlow) g.setAttribute('glow', new THREE.Float32BufferAttribute(this.glow, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

// ---------------------------------------------------------------- house parts
/**
 * Wall with holes: runs along x in the local frame and faces +Z. Windows and doors are really recessed.
 * openings: { x, y, w, h, door, arch, shutter, trim, lit }
 */
function wall(b, w, h, color, openings = [], { gable = 0 } = {}) {
  const shade = (y) => tint(color, mix(0.84, 1.02, clamp(y / h)));
  const cuts = new Set([-w / 2, w / 2]);
  for (const o of openings) cuts.add(o.x - o.w / 2).add(o.x + o.w / 2);
  const xs = [...cuts].sort((p, q) => p - q);
  for (let i = 0; i + 1 < xs.length; i += 1) {
    const [x0, x1] = [xs[i], xs[i + 1]];
    if (x1 - x0 < 1e-4) continue;
    const mid = (x0 + x1) / 2;
    const holes = openings.filter((o) => abs(mid - o.x) < o.w / 2).sort((p, q) => p.y - q.y);
    let y = 0;
    for (const [y0, y1] of [...holes.map((o) => [o.y, o.y + o.h]), [h, h]]) {
      if (y0 - y > 1e-4) {
        b.quad([x0, y, 0], [x1, y, 0], [x1, y0, 0], [x0, y0, 0], [shade(y), shade(y), shade(y0), shade(y0)]);
      }
      y = y1;
    }
  }
  if (gable) b.tri([-w / 2, h, 0], [w / 2, h, 0], [0, h + gable, 0], shade(h));
  for (const o of openings) opening(b, o, shade(o.y + o.h));
}

function opening(b, o, wallColor) {
  const depth = o.door ? 0.04 : 0.034;
  const [x0, x1, y0, y1] = [o.x - o.w / 2, o.x + o.w / 2, o.y, o.y + o.h];
  const inner = tint(PAINT.wallWarm, 0.5);
  const outer = tint(PAINT.wallWarm, 0.82);
  const side = [outer, inner, inner, outer];
  b.quad([x0, y0, 0], [x0, y0, -depth], [x0, y1, -depth], [x0, y1, 0], side);
  b.quad([x1, y1, 0], [x1, y1, -depth], [x1, y0, -depth], [x1, y0, 0], side);
  if (!o.arch) b.quad([x0, y1, 0], [x0, y1, -depth], [x1, y1, -depth], [x1, y1, 0], tint(PAINT.wallWarm, 0.42));
  if (!o.door) b.quad([x0, y0, 0], [x1, y0, 0], [x1, y0, -depth], [x0, y0, -depth], tint(PAINT.wallWarm, 0.9));

  const flat = (u0, v0, u1, v1, z, color, glow = 0) => b.quad(
    [u0, v0, z], [u1, v0, z], [u1, v1, z], [u0, v1, z], color, null, glow);
  if (o.door) {
    const c = o.color || PAINT.blue;
    const dark = tint(c, 0.62);
    b.quad([x0, y0, -depth], [x1, y0, -depth], [x1, y1, -depth], [x0, y1, -depth], [dark, dark, c, c]);
    flat(o.x - 0.003, y0, o.x + 0.003, y1, -depth + 0.006, tint(c, 0.35));
    b.box(o.x, y0 - 0.004, 0.03, o.w + 0.07, 0.022, 0.07, PAINT.trim, { faces: 'flrt', hi: 1.1 });
  } else {
    flat(x0, y0, x1, y1, -depth, PAINT.glass, o.lit === false ? 0 : 1);
    if (!o.plain) {
      const bar = 0.0055;
      const ym = mix(y0, y1, 0.56);
      flat(o.x - bar, y0, o.x + bar, y1, -depth + 0.006, PAINT.trim);
      flat(x0, ym - bar, x1, ym + bar, -depth + 0.006, PAINT.trim);
    }
    b.box(o.x, y0 - 0.018, 0.014, o.w + 0.05, 0.018, 0.028, PAINT.trim, { faces: 'ft', lo: 0.75, hi: 1.12 });
  }

  // Surround: a stone frame standing slightly proud of the wall
  const t = 0.017;
  const z = 0.007;
  const trim = o.trim || PAINT.trim;
  if (o.arch) {
    const r = o.w / 2;
    const cy = y1 - r;
    const steps = o.plain ? 4 : 6;
    const arc = (i, k) => [o.x - cos((i / steps) * PI) * k, cy + sin((i / steps) * PI) * k];
    for (let i = 0; i < steps; i += 1) {
      const [ax, ay] = arc(i, r);
      const [bx, by] = arc(i + 1, r);
      const corner = i < steps / 2 ? x0 : x1;
      b.tri([corner, y1, 0], [ax, ay, 0], [bx, by, 0], wallColor);
      const [cx, cyy] = arc(i, r + t);
      const [dx, dy] = arc(i + 1, r + t);
      b.quad([ax, ay, z], [bx, by, z], [dx, dy, z], [cx, cyy, z], tint(trim, i % 2 ? 1.06 : 0.92));
    }
    flat(x0 - t, y0, x0, cy, z, trim);
    flat(x1, y0, x1 + t, cy, z, trim);
  } else if (!o.plain) {
    flat(x0 - t, y0, x0, y1, z, trim);
    flat(x1, y0, x1 + t, y1, z, trim);
    flat(x0 - t * 1.6, y1, x1 + t * 1.6, y1 + t * 1.25, z, tint(trim, 1.08));
  }
  if (o.shutter) {
    const sw = o.w * 0.52;
    for (const s of [-1, 1]) {
      const cx = o.x + s * (o.w / 2 + t * 0.4 + sw / 2);
      b.box(cx, y0 - 0.004, 0.012, sw, o.h + 0.008, 0.014, o.shutter, { faces: s < 0 ? 'flt' : 'frt', lo: 0.82, hi: 1.08 });
      flat(cx - sw * 0.3, y0 + o.h * 0.12, cx + sw * 0.3, y0 + o.h * 0.88, 0.022, tint(o.shutter, 0.64));
    }
  }
}

/** One tiled slope: eaves at z = run, ridge at z = 0. Each row tucks under the one above. */
function tileSlope(b, { w, run, rise, cols, rows, sag = 0, color = PAINT.tile, thick = 0.028 }) {
  const n = unit([0, run, rise]);
  const at = (u, t, lift) => [
    u * w, t * rise + n[1] * lift - sag * cos(PI * u) * (0.35 + 0.65 * t), (1 - t) * run + n[2] * lift];
  const bulge = min(0.024, (w / cols) * 0.27);
  const step = 0.013;
  const left = unit([-0.75, n[1], n[2]]);
  const right = unit([0.75, n[1], n[2]]);
  for (let r = 0; r < rows; r += 1) {
    const t0 = r / rows;
    const t1 = min(1, (r + 1.35) / rows);
    const drop = -step * 0.35;
    for (let c = 0; c < cols; c += 1) {
      const u0 = c / cols - 0.5;
      const u1 = (c + 1) / cols - 0.5;
      const um = (u0 + u1) / 2;
      const k = 0.86 + b.rnd() * 0.3;
      const warm = b.rnd();
      const base = [color[0] * k, color[1] * k * (0.9 + warm * 0.28), color[2] * k * (0.85 + warm * 0.35)];
      const valley = tint(base, 0.6);
      const deep = tint(base, 0.42);
      const under = tint(base, 0.66);
      const lip = tint(base, 1.16);
      const [a, m, d] = [at(u0, t0, step), at(um, t0, step + bulge), at(u1, t0, step)];
      const [e, p, f] = [at(u0, t1, drop), at(um, t1, drop + bulge), at(u1, t1, drop)];
      b.quad(a, m, p, e, [valley, lip, under, deep], [left, n, n, left]);
      b.quad(m, d, f, p, [lip, valley, deep, under], [n, right, right, n]);
    }
  }
  // Eaves board and its underside
  const board = tint(PAINT.trim, 0.8);
  const low = (u, t) => {
    const q = at(u, t, 0);
    return [q[0], q[1] - thick, q[2]];
  };
  const edge = (u) => at(u, 0, step * 0.9);
  b.quad(low(-0.5, 0), low(0.5, 0), edge(0.5), edge(-0.5), board);
  b.quad(low(0.5, 0), low(-0.5, 0), low(-0.5, 1), low(0.5, 1), tint(PAINT.wood, 0.55));
  b.quad(low(0.5, 0), low(0.5, 1), at(0.5, 1, step), at(0.5, 0, step), board);
  b.quad(low(-0.5, 1), low(-0.5, 0), at(-0.5, 0, step), at(-0.5, 1, step), board);
}

/** Gable roof, ridge along x. w and d include the eaves. */
function gableRoof(b, x, y, z, { w, d, rise, cols, rows, sag = 0.008, ridge = 6 }) {
  for (const turn of [0, PI]) {
    b.within(x, y, z, turn, () => tileSlope(b, { w, run: d / 2, rise, cols, rows, sag }));
  }
  b.within(x, y + rise, z, 0, () => {
    const at = (i) => ({ u: (i / ridge - 0.5) * (w + 0.012) });
    for (let i = 0; i < ridge; i += 1) {
      const [x0, x1] = [at(i).u, at(i + 1).u];
      const h0 = 0.037 - sag * cos((PI * x0) / w);
      const h1 = 0.031 - sag * cos((PI * x1) / w);
      const c = tint(PAINT.tile, 0.95 + b.rnd() * 0.3);
      const e = tint(c, 0.62);
      for (const s of [1, -1]) {
        const p = [[x0, h0 - 0.042, s * 0.036], [x1, h1 - 0.042, s * 0.036], [x1, h1, 0], [x0, h0, 0]];
        const nn = [unit([0, 0.5, s]), unit([0, 0.5, s]), [0, 1, 0], [0, 1, 0]];
        if (s > 0) b.quad(...p, [e, e, c, c], nn);
        else b.quad(p[1], p[0], p[3], p[2], [e, e, c, c], nn);
      }
    }
  });
}

/** Stone base: separate stones on top, a plain wall going into the ground below. */
function plinth(b, x, z, w, d, top, stones, bottom = -0.5) {
  const course = 0.13;
  for (const [turn, len, out] of [[0, w, d / 2], [HALF_PI, d, w / 2], [PI, w, d / 2], [-HALF_PI, d, w / 2]]) {
    b.within(x, 0, z, turn, () => {
      const count = max(2, Math.round((stones * len) / (w + d)));
      for (let row = 0; row < 2; row += 1) {
        const y1 = top - row * course;
        const y0 = y1 - course;
        let u = -len / 2;
        for (let i = 0; i < count; i += 1) {
          const v = i === count - 1 ? len / 2 : -len / 2 + ((i + 1 + (b.rnd() - 0.5) * 0.5) * len) / count;
          const c = tint(blend(PAINT.stone, PAINT.stoneDark, b.rnd() * 0.8), (row ? 0.78 : 0.94) + b.rnd() * 0.2);
          const e = tint(c, 0.72);
          b.quad([u, y0, out], [v, y0, out], [v, y1, out], [u, y1, out], [e, e, c, c]);
          u = v;
        }
      }
      const y = top - 2 * course;
      const deep = tint(PAINT.stone, 0.66);
      b.quad([-len / 2, bottom, out], [len / 2, bottom, out], [len / 2, y, out], [-len / 2, y, out], deep);
    });
  }
  b.box(x, top - 0.01, z, w, 0.01, d, PAINT.stone, { faces: 't', hi: 0.92 });
}

function chimney(b, x, y, z, w, h) {
  b.box(x, y, z, w, h, w, PAINT.wallWarm, { faces: 'fklr', lo: 0.78 });
  b.box(x, y + h, z, w * 1.35, 0.022, w * 1.35, PAINT.trim, { faces: 'fklrtb' });
  b.box(x, y + h + 0.022, z, w * 0.8, 0.032, w * 0.8, PAINT.woodDark, { faces: 'fklr', lo: 0.6, hi: 0.7 });
  b.box(x, y + h + 0.052, z, w * 1.25, 0.03, w * 1.25, PAINT.tile, { taper: 0.35 });
}

/** Scattered leaves and flowers: small upward facing triangles spread through a clump. */
function foliage(b, center, radius, count, size, colors) {
  for (let i = 0; i < count; i += 1) {
    const a = b.rnd() * 2 * PI;
    const v = b.rnd() * 2 - 1;
    const r = Math.sqrt(1 - v * v);
    const dir = [r * sin(a), v, r * cos(a)];
    const p = dir.map((k, j) => center[j] + k * radius[j]);
    const turn = b.rnd() * 2 * PI;
    const n = unit([dir[0] * 0.8, abs(dir[1]) * 0.6 + 0.5, dir[2] * 0.8 + 0.25]);
    const u = unit(cross([sin(turn), 0.2, cos(turn)], n));
    const w = cross(n, u);
    const corner = (t) => p.map((k, j) => k + (u[j] * cos(t) + w[j] * sin(t)) * size * (0.8 + b.rnd() * 0.5));
    const c = tint(colors[(b.rnd() * colors.length) | 0], mix(0.62, 1.2, v * 0.5 + 0.5));
    b.tri(corner(0), corner(2.1), corner(4.2), [tint(c, 0.8), c, tint(c, 1.15)], [n, n, n]);
  }
}

function pot(b, x, y, z, size, colors) {
  b.lathe(x, z, 5, [[size * 0.6, y, tint(PAINT.pot, 0.7)], [size, y + size * 1.5, PAINT.pot]]);
  foliage(b, [x, y + size * 2.3, z], [size * 1.1, size, size * 1.1], 6, size * 1.05, colors);
}

const windows = (list, common) => list.map((o) => ({ ...common, ...o }));
const LEAVES = [PAINT.leaf, tint(PAINT.leaf, 0.8), tint(PAINT.leaf, 1.25)];
const BLOOM = [PAINT.flower, PAINT.leaf, tint(PAINT.flower, 1.25)];

// ---------------------------------------------------------------- houses, near
function cottageNear() {
  const b = new Builder(11);
  const [w, d, h, rise] = [0.8, 0.6, 0.46, 0.23];
  const win = { y: 0.17, w: 0.1, h: 0.145, shutter: PAINT.blue };
  plinth(b, 0, 0, 0.86, 0.66, 0.03, 13);
  b.within(0, 0.02, d / 2, 0, () => wall(b, w, h - 0.02, PAINT.wall, [
    ...windows([{ x: -0.25 }, { x: 0.25 }], win), { x: 0, y: 0.01, w: 0.13, h: 0.27, door: true, color: PAINT.blue }]));
  b.within(0, 0.02, -d / 2, PI, () => wall(b, w, h - 0.02, PAINT.wall, windows([{ x: 0.16, w: 0.08, h: 0.1, lit: false }], { ...win, shutter: null })));
  for (const s of [-1, 1]) {
    b.within((s * w) / 2, 0.02, 0, s * HALF_PI, () => wall(b, d, h - 0.02, PAINT.wall, windows([{ x: 0 }], win), { gable: rise - 0.025 }));
  }
  gableRoof(b, 0, h - 0.028, 0, { w: 0.92, d: 0.76, rise: rise + 0.045, cols: 11, rows: 4, ridge: 6 });
  chimney(b, 0.24, 0.52, -0.13, 0.095, 0.2);
  // Canopy over the door, pots, bougainvillea climbing the corner
  b.within(0, 0.33, 0.3, 0, () => tileSlope(b, { w: 0.24, run: 0.1, rise: 0.045, cols: 4, rows: 1, thick: 0.014 }));
  pot(b, -0.115, 0.03, 0.345, 0.022, LEAVES);
  pot(b, 0.4, 0.03, 0.35, 0.026, BLOOM);
  foliage(b, [-0.4, 0.3, 0.28], [0.045, 0.16, 0.05], 34, 0.036, BLOOM);
  b.tube([-0.405, 0.02, 0.31], [-0.405, 0.3, 0.305], 0.008, 0.005, 3, PAINT.wood);
  return b.build({ withGlow: true });
}

function courtyardNear() {
  const b = new Builder(23);
  const win = { w: 0.095, h: 0.14, shutter: PAINT.green };
  plinth(b, 0, 0, 1.3, 0.8, 0.03, 10);
  // Two storey main block
  const [mw, md, mh, mx] = [0.74, 0.64, 0.7, -0.18];
  b.within(mx, 0.02, md / 2, 0, () => wall(b, mw, mh, PAINT.wall, [
    ...windows([{ x: -0.2, y: 0.42 }, { x: 0.16, y: 0.42 }, { x: -0.2, y: 0.12, lit: false }], win),
    { x: 0.14, y: 0.01, w: 0.13, h: 0.27, door: true, color: PAINT.green }]));
  b.within(mx, 0.02, -md / 2, PI, () => wall(b, mw, mh, PAINT.wall, windows([{ x: -0.16, y: 0.42 }, { x: 0.18, y: 0.42, lit: false }], { ...win, shutter: null, plain: true })));
  b.within(mx - mw / 2, 0.02, 0, -HALF_PI, () => wall(b, md, mh, PAINT.wall, windows([{ x: 0, y: 0.42 }], win), { gable: 0.22 }));
  b.within(mx + mw / 2, 0.02, 0, HALF_PI, () => wall(b, md, mh, PAINT.wall, [
    { x: -0.14, y: 0.33, w: 0.11, h: 0.25, door: true, color: PAINT.wood }], { gable: 0.22 }));
  gableRoof(b, mx, 0.692, 0, { w: 0.86, d: 0.8, rise: 0.275, cols: 8, rows: 4, ridge: 5 });
  chimney(b, -0.4, 0.78, -0.14, 0.095, 0.2);
  // Low wing, set back
  b.within(0.42, 0.02, 0.06, 0, () => wall(b, 0.46, 0.4, PAINT.wallWarm, windows([{ x: 0.08, y: 0.15 }], win)));
  b.within(0.65, 0.02, -0.12, HALF_PI, () => wall(b, 0.36, 0.4, PAINT.wallWarm, windows([{ x: 0, y: 0.15 }], { ...win, shutter: null }), { gable: 0.13 }));
  b.within(0.42, 0.02, -0.3, PI, () => wall(b, 0.46, 0.4, PAINT.wallWarm));
  gableRoof(b, 0.44, 0.4, -0.12, { w: 0.54, d: 0.48, rise: 0.165, cols: 5, rows: 2, ridge: 3, sag: 0.004 });
  // Stone steps to the upper floor
  const steps = 5;
  for (let i = 0; i < steps; i += 1) {
    const top = 0.03 + ((i + 1) * 0.32) / steps;
    const z = 0.385 - i * 0.041;
    b.box(0.255, 0.03, z - 0.0205, 0.125, top - 0.03, 0.041, PAINT.wallWarm, { faces: 'frt', lo: 0.7, hi: i % 2 ? 1.02 : 0.95 });
  }
  b.box(0.255, 0.03, 0.12, 0.125, 0.32, 0.12, PAINT.wallWarm, { faces: 'frt', lo: 0.7 });
  // Courtyard wall and vine pergola
  b.box(0.63, 0.03, 0.23, 0.045, 0.15, 0.33, PAINT.wall, { faces: 'lrk' });
  b.box(0.63, 0.18, 0.23, 0.065, 0.02, 0.35, PAINT.trim, { faces: 'fklrt' });
  b.box(0.57, 0.03, 0.375, 0.15, 0.15, 0.045, PAINT.wall, { faces: 'fkl' });
  b.box(0.57, 0.18, 0.375, 0.17, 0.02, 0.065, PAINT.trim, { faces: 'fklrt' });
  for (const x of [0.36, 0.6]) b.box(x, 0.03, 0.34, 0.018, 0.31, 0.018, PAINT.wood, { faces: 'fklr' });
  b.box(0.48, 0.335, 0.34, 0.34, 0.018, 0.02, PAINT.wood, { faces: 'fklrt' });
  for (const x of [0.36, 0.44, 0.52, 0.6]) b.box(x, 0.353, 0.22, 0.012, 0.012, 0.31, PAINT.wood, { faces: 'flrt' });
  foliage(b, [0.48, 0.372, 0.22], [0.16, 0.022, 0.14], 36, 0.05, LEAVES);
  foliage(b, [0.6, 0.26, 0.35], [0.03, 0.1, 0.03], 10, 0.032, BLOOM);
  pot(b, -0.14, 0.03, 0.365, 0.024, BLOOM);
  return b.build({ withGlow: true });
}

function mansionNear() {
  const b = new Builder(37);
  const [w, d, h] = [1, 0.8, 1];
  const win = { w: 0.105, h: 0.18, shutter: PAINT.blue };
  const bare = { ...win, shutter: null };
  plinth(b, 0, 0, 1.5, 1.02, 0.06, 8);
  b.within(0, 0.03, d / 2, 0, () => wall(b, w, h, PAINT.wall, [
    ...windows([{ x: -0.33, y: 0.21 }, { x: 0.33, y: 0.21 }, { x: -0.36, y: 0.66 }, { x: 0.36, y: 0.66 }], win),
    { x: 0, y: 0.03, w: 0.17, h: 0.35, door: true, arch: true, color: PAINT.wood }]));
  b.within(0, 0.03, -d / 2, PI, () => wall(b, w, h, PAINT.wall, windows([{ x: -0.26, y: 0.66 }, { x: 0.26, y: 0.66, lit: false }], { ...bare, plain: true })));
  b.within(w / 2, 0.03, 0, HALF_PI, () => wall(b, d, h, PAINT.wall, windows(
    [{ x: -0.19, y: 0.66 }, { x: 0.19, y: 0.66 }, { x: -0.19, y: 0.21, lit: false, plain: true }, { x: 0.19, y: 0.21, plain: true }], bare), { gable: 0.27 }));
  b.within(-w / 2, 0.03, 0, -HALF_PI, () => wall(b, d, h, PAINT.wall, windows([{ x: 0, y: 0.74 }], { ...bare, h: 0.15, plain: true }), { gable: 0.27 }));
  gableRoof(b, 0, 1.012, 0, { w: 1.14, d: 0.98, rise: 0.335, cols: 8, rows: 4, ridge: 4, sag: 0.01 });
  chimney(b, 0.31, 1.13, -0.17, 0.115, 0.25);
  // String course and quoins
  for (const [turn, len, out] of [[0, w, d / 2], [HALF_PI, d, w / 2]]) {
    b.within(0, 0.54, 0, turn, () => b.box(0, 0, out + 0.008, len + 0.03, 0.026, 0.016, PAINT.trim, { faces: 'ft', lo: 0.8 }));
  }
  for (let i = 0; i < 4; i += 1) {
    const s = i % 2 ? 0.06 : 0.09;
    b.box(0.505 - s / 2, 0.09 + i * 0.24, 0.405, s, 0.1, 0.012, PAINT.trim, { faces: 'f', lo: 0.95 });
    b.box(-0.505 + s / 2, 0.09 + i * 0.24, 0.405, s, 0.1, 0.012, PAINT.trim, { faces: 'f', lo: 0.95 });
  }
  // Bay window: a wooden oriel on brackets
  b.within(0, 0.6, 0.5, 0, () => wall(b, 0.36, 0.34, PAINT.wallWarm, windows([{ x: -0.085, y: 0.09 }, { x: 0.085, y: 0.09 }], bare)));
  b.box(0, 0.6, 0.45, 0.36, 0.34, 0.1, PAINT.wallWarm, { faces: 'lrb' });
  b.box(0, 0.585, 0.455, 0.39, 0.025, 0.11, PAINT.wood, { faces: 'flrb' });
  for (const x of [-0.14, 0.14]) {
    b.quad([x - 0.014, 0.47, 0.402], [x + 0.014, 0.47, 0.402], [x + 0.014, 0.585, 0.49], [x - 0.014, 0.585, 0.49], PAINT.wood);
  }
  b.within(0, 0.935, 0.39, 0, () => tileSlope(b, { w: 0.44, run: 0.155, rise: 0.06, cols: 5, rows: 1, thick: 0.016 }));
  // Side wing with a lean-to roof
  b.within(-0.65, 0.03, 0.35, 0, () => wall(b, 0.3, 0.52, PAINT.wallWarm, windows([{ x: 0, y: 0.18, w: 0.1 }], win)));
  b.within(-0.65, 0.03, -0.3, PI, () => wall(b, 0.3, 0.52, PAINT.wallWarm));
  b.within(-0.8, 0.03, 0.025, -HALF_PI, () => wall(b, 0.65, 0.52, PAINT.wallWarm, windows([{ x: 0.12, y: 0.18, lit: false }], { ...bare, plain: true })));
  for (const [z, s] of [[0.35, 1], [-0.3, -1]]) {
    const p = [[-0.8, 0.55, z], [-0.5, 0.55, z], [-0.5, 0.69, z]];
    b.tri(...(s > 0 ? p : [p[1], p[0], p[2]]), PAINT.wallWarm);
  }
  b.within(-0.49, 0.555, 0.025, -HALF_PI, () => tileSlope(b, { w: 0.76, run: 0.38, rise: 0.165, cols: 6, rows: 2, sag: 0.004 }));
  // Step and pots
  b.box(0, 0.06, 0.45, 0.3, 0.025, 0.11, PAINT.trim, { faces: 'flrt' });
  pot(b, -0.17, 0.06, 0.45, 0.028, BLOOM);
  pot(b, 0.17, 0.06, 0.45, 0.028, LEAVES);
  return b.build({ withGlow: true });
}

const DOME = [[0.56, 0], [0.548, 0.13], [0.49, 0.27], [0.36, 0.39], [0.18, 0.47], [0, 0.5]];

function domedNear() {
  const b = new Builder(53);
  const [w, d, h] = [1.3, 1.1, 0.82];
  const win = { y: 0.27, w: 0.12, h: 0.25, arch: true };
  plinth(b, 0, 0, 2.1, 1.7, 0.1, 15, -0.8);
  b.within(0, 0.09, d / 2, 0, () => wall(b, w, h, PAINT.wall, [{ x: 0, y: 0.02, w: 0.2, h: 0.4, door: true, arch: true, color: PAINT.blue }]));
  b.within(0, 0.09, -d / 2, PI, () => wall(b, w, h, PAINT.wall, [{ x: 0, ...win, plain: true }]));
  b.within(-w / 2, 0.09, 0, -HALF_PI, () => wall(b, d, h, PAINT.wall, [{ x: -0.27, ...win }, { x: 0.27, ...win }]));
  b.within(w / 2, 0.09, 0, HALF_PI, () => wall(b, d, h, PAINT.wall, [{ x: 0.3, ...win }]));
  b.box(0, 0.9, 0, w + 0.07, 0.045, d + 0.07, PAINT.trim, { faces: 'fklrtb', lo: 0.85, hi: 1.05 });
  // Drum and dome
  const warm = PAINT.wallWarm;
  b.lathe(0, 0, 14, [[0.52, 0.94, tint(warm, 0.72)], [0.52, 1.14, warm]]);
  b.lathe(0, 0, 14, [[0.52, 1.13, tint(PAINT.trim, 0.7)], [0.585, 1.145, PAINT.trim], [0.55, 1.182, PAINT.trim]], false);
  const dome = DOME.map(([r, y], i) => [r, 1.17 + y, tint(PAINT.dome, [0.72, 0.9, 1, 1.08, 1.16, 1.2][i])]);
  b.lathe(0, 0, 14, dome);
  for (let i = 0; i < 6; i += 1) {
    b.within(0, 0.985, 0, (i * PI) / 3 + 0.22, () => {
      b.quad([-0.045, 0, 0.525], [0.045, 0, 0.525], [0.045, 0.13, 0.525], [-0.045, 0.13, 0.525], PAINT.glass, null, 1);
      b.box(0, -0.016, 0.525, 0.13, 0.016, 0.03, PAINT.trim, { faces: 'ft' });
    });
  }
  b.lathe(0, 0, 5, [[0.045, 1.655, PAINT.trim], [0.018, 1.72, PAINT.trim], [0.038, 1.76, PAINT.trim], [0, 1.92, PAINT.trim]]);
  // Tower
  const [tx, tz, tw] = [0.86, 0.3, 0.42];
  const arch = { x: 0, y: 0.35, w: 0.17, h: 0.3, arch: true };
  b.box(tx, 0.09, tz, tw + 0.05, 0.16, tw + 0.05, PAINT.stone, { faces: 'fklrt' });
  for (const turn of [0, HALF_PI, PI, -HALF_PI]) {
    b.within(tx, 0, tz, turn, () => {
      b.quad([-tw / 2, 0.2, tw / 2], [tw / 2, 0.2, tw / 2], [tw / 2, 1.55, tw / 2], [-tw / 2, 1.55, tw / 2],
        [tint(PAINT.wall, 0.82), tint(PAINT.wall, 0.82), PAINT.wall, PAINT.wall]);
      b.within(0, 1.55, tw / 2, 0, () => wall(b, tw, 0.76, PAINT.wall, [{ ...arch, plain: turn === PI || turn === -HALF_PI }]));
    });
  }
  b.box(tx, 0.92, tz, tw + 0.04, 0.03, tw + 0.04, PAINT.trim, { faces: 'fklrt' });
  b.box(tx, 1.57, tz, tw + 0.06, 0.04, tw + 0.06, PAINT.trim, { faces: 'fklrtb' });
  b.box(tx, 2.27, tz, tw + 0.1, 0.045, tw + 0.1, PAINT.trim, { faces: 'fklrtb' });
  for (const turn of [0, HALF_PI, PI, -HALF_PI]) {
    b.within(tx, 2.31, tz, turn, () => pyramidFace(b, 0.54, 0.32, 5, 3));
  }
  // Front porch: two columns, tiled canopy
  for (const x of [-0.29, 0.29]) {
    b.box(x, 0.1, 0.76, 0.075, 0.03, 0.075, PAINT.trim, { faces: 'flrt' });
    b.tube([x, 0.12, 0.76], [x, 0.54, 0.76], 0.028, 0.023, 6, tint(PAINT.wall, 0.86), PAINT.wall);
    b.box(x, 0.53, 0.76, 0.07, 0.03, 0.07, PAINT.trim, { faces: 'flrb' });
  }
  b.box(0, 0.56, 0.76, 0.7, 0.05, 0.06, PAINT.wall, { faces: 'fklrb' });
  b.within(0, 0.61, 0.55, 0, () => tileSlope(b, { w: 0.78, run: 0.28, rise: 0.12, cols: 7, rows: 2, thick: 0.02 }));
  b.box(0, 0.1, 0.72, 0.5, 0.02, 0.3, PAINT.trim, { faces: 'flrt' });
  pot(b, -0.55, 0.1, 0.64, 0.035, BLOOM);
  return b.build({ withGlow: true });
}

/** One face of the tower roof: tile rows that narrow towards the top. */
function pyramidFace(b, w, rise, cols, rows) {
  const n = unit([0, w / 2, rise]);
  const half = (t) => ((1 - t) * w) / 2;
  for (let r = 0; r < rows; r += 1) {
    const [t0, t1] = [r / rows, min(1, (r + 1.3) / rows)]; // the upper edge goes under the next row
    const count = max(1, cols - r * 2);
    for (let c = 0; c < count; c += 1) {
      const [u0, u1] = [(c / count) * 2 - 1, ((c + 1) / count) * 2 - 1];
      const base = tint(PAINT.tile, 0.85 + b.rnd() * 0.3);
      const top = tint(base, 0.6);
      const at = (u, t, lift) => [u * half(t), t * rise + lift * n[1], half(t) + lift * n[2]];
      if (r === rows - 1) b.tri(at(u0, t0, 0.012), at(u1, t0, 0.012), at(0, 1, 0), [base, base, top]);
      else b.quad(at(u0, t0, 0.012), at(u1, t0, 0.012), at(u1, t1, -0.004), at(u0, t1, -0.004), [base, base, top, top]);
    }
  }
}

// ---------------------------------------------------------------- houses, far
// Silhouette of the near model; the average colour of tiles and walls goes into the vertex colours.
const FAR = {
  tile: tint(PAINT.tile, 0.76),
  wall: tint(PAINT.wall, 0.93),
  warm: tint(PAINT.wallWarm, 0.93),
  stone: tint(PAINT.stone, 0.78),
};

function farRoof(b, x, y, z, w, d, rise) {
  const lift = 0.025;
  const e = tint(FAR.tile, 0.95);
  for (const turn of [0, PI]) {
    b.within(x, y + lift, z, turn, () => b.quad([-w / 2, 0, d / 2], [w / 2, 0, d / 2], [w / 2, rise, 0], [-w / 2, rise, 0], [e, e, FAR.tile, FAR.tile]));
  }
  for (const s of [1, -1]) {
    b.within(x, y, z, s * HALF_PI, () => b.tri([-d / 2, 0, w / 2], [d / 2, 0, w / 2], [0, rise + lift, w / 2], FAR.wall));
  }
}
function farWindow(b, x, y, z, w, h, turn = 0, glow = 1, color = PAINT.glass) {
  b.within(x, y, z, turn, () => b.quad([-w / 2, 0, 0.01], [w / 2, 0, 0.01], [w / 2, h, 0.01], [-w / 2, h, 0.01], color, null, glow));
}

/** Far window with shutters: a shutter strip behind, glass in front. */
function farShuttered(b, x, y, z, w, h, color) {
  farWindow(b, x, y - 0.004, z - 0.008, w * 2.1, h + 0.008, 0, 0, color);
  farWindow(b, x, y, z, w, h);
}

function cottageFar() {
  const b = new Builder();
  b.box(0, -0.5, 0, 0.86, 0.53, 0.66, FAR.stone);
  b.box(0, 0.02, 0, 0.8, 0.44, 0.6, FAR.wall, { faces: 'fklr' });
  farRoof(b, 0, 0.435, 0, 0.92, 0.76, 0.27);
  b.box(0.24, 0.52, -0.13, 0.1, 0.29, 0.1, FAR.warm);
  for (const x of [-0.25, 0.25]) farShuttered(b, x, 0.19, 0.302, 0.1, 0.145, PAINT.blue);
  farWindow(b, 0, 0.03, 0.3, 0.13, 0.27, 0, 0, tint(PAINT.blue, 0.8));
  for (const s of [-1, 1]) farWindow(b, s * 0.4, 0.19, 0, 0.095, 0.14, s * HALF_PI);
  return b.build({ withGlow: true });
}

function courtyardFar() {
  const b = new Builder();
  b.box(0, -0.5, 0, 1.3, 0.53, 0.8, FAR.stone);
  b.box(-0.18, 0.02, 0, 0.74, 0.7, 0.64, FAR.wall, { faces: 'fklr' });
  farRoof(b, -0.18, 0.692, 0, 0.86, 0.8, 0.275);
  b.box(0.42, 0.02, -0.12, 0.46, 0.4, 0.36, FAR.warm, { faces: 'fkr' });
  farRoof(b, 0.44, 0.4, -0.12, 0.54, 0.48, 0.165);
  b.box(-0.4, 0.78, -0.14, 0.1, 0.29, 0.1, FAR.warm);
  b.box(0.255, 0.03, 0.2, 0.125, 0.24, 0.3, FAR.warm, { faces: 'frt', lo: 0.75 });
  b.box(0.57, 0.03, 0.375, 0.17, 0.17, 0.05, FAR.wall, { faces: 'frt' });
  b.box(0.48, 0.345, 0.22, 0.34, 0.03, 0.3, tint(PAINT.leaf, 0.9), { faces: 'frt' });
  for (const x of [-0.38, -0.02]) farShuttered(b, x, 0.44, 0.322, 0.095, 0.14, PAINT.green);
  farWindow(b, -0.38, 0.136, 0.314, 0.2, 0.148, 0, 0, PAINT.green);
  farWindow(b, -0.38, 0.14, 0.322, 0.095, 0.14, 0, 0);
  farWindow(b, -0.04, 0.03, 0.32, 0.13, 0.27, 0, 0, tint(PAINT.green, 0.8));
  farWindow(b, -0.55, 0.44, 0, 0.095, 0.14, -HALF_PI);
  farWindow(b, 0.65, 0.17, -0.12, 0.095, 0.14, HALF_PI);
  return b.build({ withGlow: true });
}

function mansionFar() {
  const b = new Builder();
  b.box(0, -0.5, 0, 1.5, 0.56, 1.02, FAR.stone);
  b.box(0, 0.03, 0, 1, 1, 0.8, FAR.wall, { faces: 'fklr' });
  farRoof(b, 0, 1.012, 0, 1.14, 0.98, 0.335);
  b.box(-0.65, 0.03, 0.025, 0.3, 0.55, 0.65, FAR.warm, { faces: 'fkl' });
  b.within(-0.49, 0.58, 0.025, -HALF_PI, () => {
    b.quad([-0.38, 0, 0.38], [0.38, 0, 0.38], [0.38, 0.165, 0], [-0.38, 0.165, 0], FAR.tile);
  });
  b.box(0.31, 1.13, -0.17, 0.12, 0.36, 0.12, FAR.warm);
  b.box(0, 0.585, 0.45, 0.37, 0.36, 0.1, FAR.warm, { faces: 'flr' });
  b.quad([-0.22, 0.945, 0.56], [0.22, 0.945, 0.56], [0.22, 1.02, 0.39], [-0.22, 1.02, 0.39], FAR.tile);
  for (const x of [-0.33, 0.33]) farShuttered(b, x, 0.24, 0.402, 0.105, 0.18, PAINT.blue);
  for (const x of [-0.36, 0.36]) farShuttered(b, x, 0.69, 0.402, 0.105, 0.18, PAINT.blue);
  for (const x of [-0.085, 0.085]) farWindow(b, x, 0.69, 0.5, 0.105, 0.18);
  farWindow(b, 0, 0.06, 0.4, 0.17, 0.35, 0, 0, tint(PAINT.wood, 0.8));
  for (const z of [-0.19, 0.19]) farWindow(b, 0.5, 0.69, z, 0.105, 0.18, HALF_PI);
  farWindow(b, 0.5, 0.24, -0.19, 0.105, 0.18, HALF_PI);
  farWindow(b, -0.65, 0.21, 0.35, 0.1, 0.18);
  return b.build({ withGlow: true });
}

function domedFar() {
  const b = new Builder();
  b.box(0, -0.8, 0, 2.1, 0.9, 1.7, FAR.stone);
  b.box(0, 0.09, 0, 1.33, 0.855, 1.13, FAR.wall);
  const c = (k) => tint(PAINT.dome, k);
  b.lathe(0, 0, 7, [[0.55, 0.94, tint(FAR.warm, 0.85)], [0.57, 1.17, c(0.8)], [0.42, 1.52, c(1.02)], [0, 1.72, c(1.15)]]);
  b.box(0.86, 0.09, 0.3, 0.44, 2.22, 0.44, FAR.wall, { faces: 'fklr' });
  for (const turn of [0, HALF_PI, PI, -HALF_PI]) {
    b.within(0.86, 2.31, 0.3, turn, () => b.tri([-0.27, 0, 0.27], [0.27, 0, 0.27], [0, 0.32, 0], FAR.tile));
  }
  b.quad([-0.39, 0.62, 0.83], [0.39, 0.62, 0.83], [0.39, 0.75, 0.55], [-0.39, 0.75, 0.55], FAR.tile);
  farWindow(b, 0.86, 1.92, 0.52, 0.16, 0.26);
  farWindow(b, 1.08, 1.92, 0.3, 0.16, 0.26, HALF_PI);
  farWindow(b, 0, 0.11, 0.565, 0.2, 0.38, 0, 0, tint(PAINT.blue, 0.8));
  for (const z of [-0.27, 0.27]) farWindow(b, -0.665, 0.37, z, 0.12, 0.22, -HALF_PI);
  return b.build({ withGlow: true });
}

export function houseModels() {
  return [[cottageNear, cottageFar], [courtyardNear, courtyardFar], [mansionNear, mansionFar], [domedNear, domedFar]]
    .map(([makeNear, makeFar]) => {
      const near = makeNear();
      return { near, far: makeFar(), height: near.boundingBox.max.y };
    });
}

// ---------------------------------------------------------------- plants
// The trunk is multiplied by the instance colour too, so its base stays dark brown under a green tone.
const BARK = [1.35, 0.62, 0.78];
const LUMP = {
  tiny: new THREE.OctahedronGeometry(1, 0).attributes.position.array,
  low: new THREE.IcosahedronGeometry(1, 0).attributes.position.array,
};

/** Distance of a point in units of the ellipsoid clump; 1 = surface. */
const depthIn = (p, l) => hypot((p[0] - l.c[0]) / l.r[0], (p[1] - l.c[1]) / l.r[1], (p[2] - l.c[2]) / l.r[2]);

/**
 * Overlapping irregular leaf clumps. lumps: { c, r }.
 * They darken underneath and where they sink into each other; hidden triangles are dropped.
 */
function crown(b, lumps, { rough = 0.22, floor = -1, tufts = 0, tuftSize = 0.1, droop = 0, leaves = 0, leafSize = 0.12, fall = 0.75, facet = 0.4, light = 1 } = {}) {
  const top = max(...lumps.map((l) => l.c[1] + l.r[1]));
  const bottom = min(...lumps.map((l) => l.c[1] - l.r[1]));
  const shade = (p, self) => {
    let k = mix(0.42, 1.12, clamp((p[1] - bottom) / (top - bottom)) ** 0.8);
    for (const o of lumps) if (o !== self) k *= mix(0.55, 1, clamp((depthIn(p, o) - 0.72) / 0.6));
    return k * light;
  };
  const leafColor = (p, self, extra = 1) => {
    const k = shade(p, self) * extra * (1 + 0.14 * wobble(p[0] * 5, p[1] * 5, p[2] * 5, self.o));
    return [k * mix(0.86, 1.04, clamp(k)), k, k * mix(0.9, 0.84, clamp(k))];
  };
  const direction = (l, p) => {
    const d = unit([(p[0] - l.c[0]) / l.r[0], (p[1] - l.c[1]) / l.r[1], (p[2] - l.c[2]) / l.r[2]]);
    return unit([d[0], d[1] * 0.85 + 0.22, d[2]]);
  };
  lumps.forEach((l, i) => { l.o = i * 2.3 + b.rnd() * 6; });
  for (const l of lumps) {
    const src = LUMP.low;
    const turn = b.rnd() * 6;
    const tilt = b.rnd() * 0.9 - 0.45;
    const verts = [];
    for (let i = 0; i < src.length; i += 3) {
      const y1 = src[i + 1] * cos(tilt) - src[i + 2] * sin(tilt);
      const z1 = src[i + 1] * sin(tilt) + src[i + 2] * cos(tilt);
      const v = [src[i] * cos(turn) + z1 * sin(turn), y1, z1 * cos(turn) - src[i] * sin(turn)];
      const q = 1 + rough * wobble(v[0] * 1.5, v[1] * 1.5, v[2] * 1.5, l.o);
      verts.push([l.c[0] + v[0] * l.r[0] * q, max(floor, l.c[1] + v[1] * l.r[1] * q), l.c[2] + v[2] * l.r[2] * q]);
    }
    for (let i = 0; i < verts.length; i += 3) {
      const t = [verts[i], verts[i + 1], verts[i + 2]];
      if (lumps.some((o) => o !== l && t.every((p) => depthIn(p, o) < 0.84))) continue;
      if (t.every((p) => p[1] <= floor + 1e-4)) continue;
      const f = unit(cross(sub(t[1], t[0]), sub(t[2], t[0])));
      b.tri(...t, t.map((p) => leafColor(p, l)), t.map((p) => unit(blend(direction(l, p), f, facet))));
    }
  }
  // Leaf scales over the surface: dark at the base, light and lifted at the tip
  for (let i = 0, tries = 0; i < leaves && tries < leaves * 12; tries += 1) {
    const l = lumps[(b.rnd() * lumps.length) | 0];
    const a = tries * 2.4 + b.rnd();
    const v = b.rnd() ** 0.8 * 1.55 - 0.55;
    const s = Math.sqrt(max(0, 1 - v * v));
    const d = [s * sin(a), v, s * cos(a)];
    const p = d.map((k, j) => l.c[j] + k * l.r[j] * 0.93);
    if (p[1] < floor + 0.04 || lumps.some((o) => o !== l && depthIn(p, o) < 0.98)) continue;
    const side = unit(cross([b.rnd() - 0.5, 0.75, b.rnd() - 0.5], d));
    const down = cross(side, d);
    const size = leafSize * (0.75 + b.rnd() * 0.5);
    const lean = b.rnd() * 1.4 - 0.7;
    const sign = b.rnd() < fall ? 1 : -1;
    const tip = p.map((k, j) => k + (down[j] * sign * 0.8 + side[j] * lean * 0.6 + d[j] * 0.5) * size);
    const p0 = p.map((k, j) => k - side[j] * size * 0.66);
    const p1 = p.map((k, j) => k + side[j] * size * 0.66);
    const n = direction(l, p);
    const spread = [unit(blend(n, side, -0.35)), unit(blend(n, side, 0.35)), n];
    const tone = 0.86 + b.rnd() * 0.32;
    const [c, e] = [leafColor(p, l, 0.72 * tone), leafColor(tip, l, 1.18 * tone)];
    const outward = cross(sub(p1, p0), sub(tip, p0)).reduce((t, k, j) => t + k * d[j], 0) > 0;
    if (outward) b.tri(p0, p1, tip, [c, c, e], spread);
    else b.tri(p1, p0, tip, [c, c, e], [spread[1], spread[0], n]);
    i += 1;
  }
  // Leaf tips that break the silhouette; drawn on both sides
  for (let i = 0, tries = 0; i < tufts && tries < tufts * 12; tries += 1) {
    const l = lumps[(b.rnd() * lumps.length) | 0];
    const a = b.rnd() * 2 * PI;
    const v = b.rnd() * 1.5 - 0.5;
    const s = Math.sqrt(max(0, 1 - v * v));
    const d = [s * sin(a), v, s * cos(a)];
    const p = d.map((k, j) => l.c[j] + k * l.r[j] * 0.9);
    if (p[1] < floor + 0.03 || lumps.some((o) => o !== l && depthIn(p, o) < 1)) continue;
    const side = unit(cross(d, [b.rnd() - 0.5, b.rnd() - 0.5, b.rnd() - 0.5]));
    const across = cross(d, side);
    const size = tuftSize * (0.7 + b.rnd() * 0.6);
    const lean = b.rnd() * 1.2 - 0.6;
    const tip = p.map((k, j) => k + (d[j] * 1.1 + across[j] * lean + (j === 1 ? -droop : 0)) * size);
    const p0 = p.map((k, j) => k - side[j] * size * 0.62);
    const p1 = p.map((k, j) => k + side[j] * size * 0.62);
    const n = direction(l, p);
    const [c, e] = [leafColor(p, l, 0.92), leafColor(tip, l, 1.12)];
    b.tri(p0, p1, tip, [c, c, e], [n, n, n]);
    b.tri(p1, p0, tip, [c, c, e], [n, n, n]);
    i += 1;
  }
}

/** Bending trunk: points are [x, y, z, radius]. */
function trunk(b, points, sides, color = BARK) {
  for (let i = 0; i + 1 < points.length; i += 1) {
    const k = (j) => tint(color, mix(0.75, 1, j / (points.length - 1)));
    // Rings are level and shared, so no gap opens at a bend
    const ring = ([x, y, z, r], s) => {
      const a = (s / sides) * 2 * PI;
      return [[x + sin(a) * r, y, z + cos(a) * r], unit([sin(a), 0.1, cos(a)])];
    };
    for (let s = 0; s < sides; s += 1) {
      const q = [ring(points[i], s), ring(points[i], s + 1), ring(points[i + 1], s + 1), ring(points[i + 1], s)];
      const c = [k(i), k(i), k(i + 1), k(i + 1)];
      const [v, n] = [q.map((e) => e[0]), q.map((e) => e[1])];
      if (points[i + 1][3] > 0) b.quad(...v, c, n);
      else b.tri(...v.slice(0, 3), c.slice(0, 3), n.slice(0, 3));
    }
  }
}

const lump = (x, y, z, rx, ry, rz) => ({ c: [x, y, z], r: [rx, ry, rz] });

/** Far plant: a flat dome of 13 triangles. Always seen from above, so the underside is left open. */
function farCrown(b, y0, y1, y2, r, light = 1) {
  const c = (k) => [k * light, k * light, k * 0.87 * light];
  const sides = 5;
  const at = (radius, y, i) => {
    const a = (i / sides) * 2 * PI + 0.4;
    return [sin(a) * radius, y, cos(a) * radius];
  };
  const normal = (up, i) => {
    const a = (i / sides) * 2 * PI + 0.4;
    return unit([sin(a), up, cos(a)]);
  };
  for (let i = 0; i < sides; i += 1) {
    const bend = 1 + 0.16 * (i % 2) - 0.08;
    const next = 1 + 0.16 * (((i + 1) % sides) % 2) - 0.08;
    b.quad(at(r * bend, y0, i), at(r * next, y0, i + 1), at(r * 0.62, y1, i + 1), at(r * 0.62, y1, i),
      [c(0.5), c(0.5), c(0.95), c(0.95)], [normal(0.25, i), normal(0.25, i + 1), normal(1, i + 1), normal(1, i)]);
  }
  const top = (i) => at(r * 0.62, i === 2 ? y2 : y1, i);
  for (let i = 1; i + 1 < sides; i += 1) b.tri(top(0), top(i), top(i + 1), c(1.05), [normal(1.6, 0), normal(1.6, i), normal(1.6, i + 1)]);
}

function scrubModels() {
  const lumps = [
    lump(0, 0.27, 0, 0.31, 0.31, 0.3), lump(-0.25, 0.19, 0.12, 0.24, 0.22, 0.22), lump(0.25, 0.2, 0.08, 0.23, 0.24, 0.24),
    lump(0.06, 0.16, -0.28, 0.24, 0.21, 0.2), lump(0.03, 0.14, 0.31, 0.21, 0.19, 0.18), lump(-0.17, 0.41, -0.09, 0.19, 0.18, 0.19),
    lump(0.15, 0.46, 0.02, 0.16, 0.15, 0.16),
  ];
  const near = new Builder(101);
  crown(near, lumps, { floor: -0.06, leaves: 146, leafSize: 0.115, tufts: 22, tuftSize: 0.08, fall: 0.35, rough: 0.2 });
  const mid = new Builder(102);
  crown(mid, [lump(-0.13, 0.3, 0, 0.34, 0.36, 0.34), lump(0.24, 0.24, 0.08, 0.28, 0.32, 0.3), lump(0, 0.18, 0.26, 0.28, 0.25, 0.26), lump(0.03, 0.24, -0.24, 0.28, 0.27, 0.26)], { floor: -0.06, leaves: 12, leafSize: 0.18, fall: 0.35 });
  const far = new Builder();
  farCrown(far, -0.06, 0.5, 0.66, 0.5);
  return { near, mid, far, tones: ['#66783f', '#7d8548', '#566a3c', '#918c5a', '#6d7f58'] };
}

function pineModels() {
  const lumps = [
    lump(0.02, 1.08, 0, 0.32, 0.2, 0.3), lump(0.33, 0.93, 0.11, 0.24, 0.15, 0.23), lump(-0.31, 0.9, -0.12, 0.25, 0.15, 0.23),
    lump(-0.13, 0.97, 0.28, 0.24, 0.15, 0.21), lump(0.12, 0.94, -0.3, 0.24, 0.15, 0.21), lump(-0.27, 0.66, 0.13, 0.14, 0.085, 0.13),
  ];
  const near = new Builder(111);
  trunk(near, [[0, -0.12, 0, 0.075], [0.035, 0.28, 0.01, 0.052], [-0.01, 0.62, 0, 0.042], [0.02, 0.98, 0, 0.024]], 5);
  trunk(near, [[0.01, 0.52, 0, 0.026], [0.28, 0.86, 0.09, 0.013]], 3);
  trunk(near, [[0.012, 0.44, 0, 0.026], [-0.25, 0.7, 0.05, 0.014], [-0.3, 0.86, -0.08, 0.01]], 3);
  trunk(near, [[0, 0.66, 0, 0.022], [0.08, 0.9, -0.24, 0.01]], 3);
  crown(near, lumps, { leaves: 118, leafSize: 0.108, tufts: 14, tuftSize: 0.09, rough: 0.2 });
  const mid = new Builder(112);
  trunk(mid, [[0, -0.12, 0, 0.075], [0.02, 0.95, 0, 0]], 3);
  crown(mid, [lump(0.02, 1.06, 0, 0.36, 0.22, 0.34), lump(0.3, 0.92, 0.12, 0.29, 0.17, 0.29), lump(-0.27, 0.9, -0.08, 0.32, 0.17, 0.38)], { leaves: 10, leafSize: 0.17 });
  const far = new Builder();
  far.tube([0, -0.12, 0], [0, 0.9, 0], 0.07, 0, 3, tint(BARK, 0.9));
  farCrown(far, 0.82, 1.17, 1.26, 0.53);
  return { near, mid, far, tones: ['#4a6440', '#587046', '#6b7c4c', '#7b8a63'] };
}

/** Cypress: a narrow, flame shaped column. Rings twist as they rise, tips point up. */
function cypress(b, sides, rings, tufts) {
  const radius = (t) => 0.205 * Math.min(1, t * 5 + 0.45) * (1 - t ** 2.6) ** 0.9;
  const at = (i, j) => {
    const t = j / rings;
    const a = ((i % sides) / sides) * 2 * PI + t * 1.5;
    const r = radius(t) * (1 + 0.2 * wobble(cos(a) * 2.2, t * 5, sin(a) * 2.2, 3.3));
    return [[sin(a) * r + 0.02 * sin(t * 3), -0.02 + t * 1.6, cos(a) * r], a, t];
  };
  const color = (a, t) => {
    const k = mix(0.5, 1.12, t ** 0.7) * (1 + 0.2 * wobble(cos(a) * 4, t * 9, sin(a) * 4, 1.4));
    return [k * 0.96, k, k * 0.88];
  };
  const normal = (a, t) => unit([sin(a), 0.12 + t * 0.5, cos(a)]);
  for (let j = 0; j < rings; j += 1) {
    for (let i = 0; i < sides; i += 1) {
      const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      const c = q.map(([, a, t]) => color(a, t));
      const n = q.map(([, a, t]) => normal(a, t));
      if (j === rings - 1) b.tri(q[0][0], q[1][0], q[2][0], c.slice(0, 3), n.slice(0, 3));
      else b.quad(...q.map((v) => v[0]), c, n);
    }
  }
  for (let i = 0; i < tufts; i += 1) {
    const t = 0.05 + 0.78 * ((i + b.rnd()) / tufts);
    const a = i * 2.4 + b.rnd() * 0.6;
    const r = radius(t) * 0.94;
    const y = -0.02 + t * 1.6;
    const s = (0.04 + b.rnd() * 0.025) * (1 - 0.45 * t ** 3);
    const p = (da, dr, dy) => [sin(a + da) * (r + dr) + 0.02 * sin(t * 3), y + dy, cos(a + da) * (r + dr)];
    const spread = min(0.6, (s * 0.85) / max(0.05, r));
    const [p0, p1, tip] = [p(-spread, 0, 0), p(spread, 0, 0), p(0.1, s * 0.62, s * 3)];
    const c = tint(color(a, t), 0.8);
    const e = tint(color(a, t), 1.3);
    const n = normal(a, t);
    b.tri(p0, p1, tip, [c, c, e], [n, n, n]);
    b.tri(p1, p0, tip, [c, c, e], [n, n, n]);
  }
}

function cypressModels() {
  const near = new Builder(121);
  near.tube([0, -0.12, 0], [0, 0.08, 0], 0.045, 0.04, 5, tint(BARK, 0.8));
  cypress(near, 9, 10, 64);
  const mid = new Builder(122);
  cypress(mid, 6, 6, 10);
  const far = new Builder();
  const c = (k) => [k * 0.96, k, k * 0.88];
  far.lathe(0, 0, 4, [[0.15, -0.04, c(0.5)], [0.235, 0.5, c(0.8)], [0, 1.58, c(1.08)]]);
  return { near, mid, far, tones: ['#36503a', '#415a40', '#3c5434'] };
}

/** Rock: a sphere cut by random planes, flat shaded. */
function boulder(b, source, center, radius, planes) {
  const chip = (v) => {
    let p = [...v];
    for (const [n, d] of planes) {
      const over = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - d;
      if (over > 0) p = p.map((k, i) => k - n[i] * over);
    }
    return p.map((k, i) => center[i] + k * radius[i]);
  };
  const color = (p, n) => {
    const h = clamp((p[1] + 0.1) / 0.5);
    const k = mix(0.55, 1.05, h) * (0.92 + 0.13 * n[1]) * (1 + 0.1 * sin(p[1] * 34 + p[0] * 6) + 0.1 * wobble(p[0] * 6, p[1] * 6, p[2] * 6, 2));
    return [k, k * 0.985, k * 0.95];
  };
  for (let i = 0; i < source.length; i += 9) {
    const t = [0, 3, 6].map((o) => chip([source[i + o], source[i + o + 1], source[i + o + 2]]));
    if (t.every((p) => p[1] < -0.12)) continue;
    const n = cross(sub(t[1], t[0]), sub(t[2], t[0]));
    if (hypot(...n) < 1e-7) continue;
    const f = unit(n);
    b.tri(...t, t.map((p) => color(p, f)));
  }
}

function rockModels() {
  const planes = (seed, count) => {
    const rnd = random(seed);
    return Array.from({ length: count }, () => {
      const a = rnd() * 2 * PI;
      const y = rnd() * 1.5 - 0.5;
      return [unit([sin(a), y, cos(a)]), 0.62 + rnd() * 0.26];
    });
  };
  const ico = (detail) => new THREE.IcosahedronGeometry(1, detail).attributes.position.array;
  const [big, small, pebble] = [planes(131, 13), planes(132, 9), planes(133, 8)];
  const near = new Builder();
  boulder(near, ico(2), [-0.05, 0.13, 0], [0.5, 0.42, 0.44], big);
  boulder(near, ico(1), [0.34, 0.03, 0.2], [0.24, 0.24, 0.22], small);
  boulder(near, ico(0), [-0.36, -0.01, 0.31], [0.13, 0.13, 0.12], pebble);
  const mid = new Builder();
  boulder(mid, ico(1), [-0.05, 0.13, 0], [0.5, 0.42, 0.44], big);
  boulder(mid, LUMP.tiny, [0.34, 0.03, 0.2], [0.25, 0.25, 0.23], small);
  const far = new Builder();
  const c = (k) => [k, k * 0.985, k * 0.95];
  far.lathe(0, 0.02, 5, [[0.47, -0.08, c(0.55)], [0.36, 0.3, c(0.86)], [0, 0.42, c(1.02)]], false);
  return { near, mid, far, tones: ['#b09f86', '#9a8b78', '#a7977f'] };
}

function oliveModels() {
  const lumps = [
    lump(-0.25, 0.63, 0.05, 0.19, 0.14, 0.18), lump(0.24, 0.66, -0.05, 0.2, 0.15, 0.18), lump(0.01, 0.77, 0.02, 0.2, 0.14, 0.19),
    lump(0.07, 0.6, 0.23, 0.17, 0.12, 0.15), lump(-0.06, 0.62, -0.24, 0.18, 0.13, 0.16), lump(0.36, 0.52, 0.11, 0.1, 0.075, 0.1),
    lump(-0.38, 0.5, -0.07, 0.1, 0.075, 0.1),
  ];
  const bark = [1.02, 0.78, 0.86];
  const near = new Builder(141);
  trunk(near, [[0.03, -0.12, 0, 0.1], [-0.03, 0.12, 0.02, 0.062], [0.045, 0.28, -0.01, 0.055]], 5, bark);
  trunk(near, [[0.04, 0.26, -0.01, 0.045], [-0.1, 0.4, 0.04, 0.03], [-0.23, 0.6, 0.04, 0.014]], 4, bark);
  trunk(near, [[0.045, 0.27, -0.01, 0.045], [0.12, 0.42, -0.05, 0.028], [0.25, 0.62, -0.04, 0.013]], 4, bark);
  trunk(near, [[0.04, 0.3, 0, 0.026], [0.06, 0.58, 0.18, 0.01]], 3, bark);
  crown(near, lumps, { leaves: 98, leafSize: 0.092, tufts: 12, tuftSize: 0.09, droop: 0.25, rough: 0.2, light: 1.08 });
  const mid = new Builder(142);
  trunk(mid, [[0.03, -0.12, 0, 0.1], [0, 0.26, 0, 0.055]], 3, bark);
  trunk(mid, [[0.01, 0.22, 0, 0.045], [-0.22, 0.6, 0.04, 0]], 3, bark);
  trunk(mid, [[0.01, 0.22, 0, 0.045], [0.24, 0.62, -0.04, 0]], 3, bark);
  crown(mid, [lump(-0.26, 0.6, 0.04, 0.24, 0.18, 0.22), lump(0.27, 0.62, -0.03, 0.25, 0.19, 0.22), lump(0.01, 0.71, 0.1, 0.25, 0.19, 0.26)], { leaves: 16, leafSize: 0.14, rough: 0.2, light: 1.08 });
  const far = new Builder();
  far.tube([0.02, -0.12, 0], [0, 0.6, 0], 0.09, 0, 3, tint(bark, 0.9));
  farCrown(far, 0.5, 0.8, 0.88, 0.45, 1.08);
  return { near, mid, far, tones: ['#8a9678', '#9aa688', '#7c8a6c', '#a3a98a'] };
}

/** Matches the area weighted mean colour to the near model, so switching detail does not flash. */
function matchColor(geometry, reference) {
  const mean = (g) => {
    const [p, c] = [g.attributes.position.array, g.attributes.color.array];
    const sum = [0, 0, 0];
    let area = 0;
    for (let i = 0; i < p.length; i += 9) {
      const e = sub([p[i + 3], p[i + 4], p[i + 5]], [p[i], p[i + 1], p[i + 2]]);
      const f = sub([p[i + 6], p[i + 7], p[i + 8]], [p[i], p[i + 1], p[i + 2]]);
      const n = cross(e, f);
      // Upward faces cover more of the picture
      const s = hypot(...n) * (n[1] >= 0 ? 1 : 0.35);
      area += s;
      for (let k = 0; k < 3; k += 1) sum[k] += (s * (c[i + k] + c[i + 3 + k] + c[i + 6 + k])) / 3;
    }
    return sum.map((v) => v / area);
  };
  const [a, b] = [mean(geometry), mean(reference)];
  const c = geometry.attributes.color.array;
  for (let i = 0; i < c.length; i += 1) c[i] *= b[i % 3] / a[i % 3];
  return geometry;
}

export function plantModels() {
  const all = { scrub: scrubModels(), pine: pineModels(), cypress: cypressModels(), rock: rockModels(), olive: oliveModels() };
  return Object.fromEntries(Object.entries(all).map(([key, m]) => {
    const near = m.near.build();
    return [key, { near, mid: matchColor(m.mid.build(), near), far: matchColor(m.far.build(), near), tones: m.tones }];
  }));
}

// ---------------------------------------------------------------- boats
/**
 * Hull, bow at +Z. profile: [width ratio, y] from keel to rail; bands: strake colours.
 * The rail rises at the bow (sheer). deck is the deck colour.
 */
function hull(b, { length, beam, stations, profile, bands, deck, deckDrop = 0.03, sheer = 0.1, stern = 0.72, rail = null }) {
  const top = profile[profile.length - 1][1];
  const point = (t, j) => {
    const k = 2 * t - 1;
    const width = (k > 0 ? 1 - k ** 2.4 : 1 - (1 - stern) * k * k) * (beam / 2);
    const [f, y] = profile[j];
    const rise = clamp((y + 0.1) / (top + 0.1));
    const flare = mix(max(0, k) ** 3 * 0.1, 0, rise) * length;
    return [max(0.004, width * mix(f, 1, max(0, k) * 0.2 * f)), y + rise * sheer * (max(0, k) ** 2 + 0.35 * min(0, k) ** 2), (t - 0.5) * length - flare];
  };
  const normal = (t, j) => {
    const along = sub(point(min(1, t + 0.04), j), point(max(0, t - 0.04), j));
    const up = sub(point(t, j + 1), point(t, j));
    return unit(cross(up, along));
  };
  const flip = (p) => [-p[0], p[1], p[2]];
  for (let i = 0; i < stations; i += 1) {
    const [t0, t1] = [i / stations, (i + 1) / stations];
    for (let j = 0; j + 1 < profile.length; j += 1) {
      const p = [point(t0, j), point(t0, j + 1), point(t1, j + 1), point(t1, j)];
      const n = [normal(t0, j), normal(t0, j), normal(t1, j), normal(t1, j)];
      b.quad(...p, bands[j], n);
      b.quad(...[3, 2, 1, 0].map((k) => flip(p[k])), bands[j], [3, 2, 1, 0].map((k) => flip(n[k])));
    }
    const last = profile.length - 1;
    const inner = (t) => {
      const q = point(t, last);
      return [q[0] * 0.97, q[1] - deckDrop, q[2]];
    };
    const [a, c] = [inner(t0), inner(t1)];
    b.quad(a, flip(a), flip(c), c, tint(deck, i % 2 ? 0.94 : 1.04));
    if (rail) {
      const lip = (t, k, y) => {
        const q = point(t, last);
        return [max(0, q[0] - k), q[1] + y, q[2]];
      };
      const outer = [lip(t0, -0.012, 0.012), lip(t1, -0.012, 0.012), lip(t1, 0.028, 0.012), lip(t0, 0.028, 0.012)];
      const wallIn = [lip(t0, 0.028, 0.012), lip(t1, 0.028, 0.012), lip(t1, 0.028, -deckDrop), lip(t0, 0.028, -deckDrop)];
      for (const [q, k] of [[outer, 1], [wallIn, 0.6]]) {
        b.quad(q[1], q[0], q[3], q[2], tint(rail, k));
        b.quad(...[q[0], q[1], q[2], q[3]].map(flip), tint(rail, k));
      }
    }
  }
  // Transom
  for (let j = 0; j + 1 < profile.length; j += 1) {
    const [p, q] = [point(0, j), point(0, j + 1)];
    b.quad(p, flip(p), flip(q), q, tint(bands[j], 0.85));
  }
}

export function ferryModel() {
  const b = new Builder(151);
  const white = linear('#f6f2e8');
  const navy = linear('#24566b');
  const glass = linear('#3d6270');
  const red = linear('#b8321f');
  hull(b, {
    length: 1.8, beam: 0.52, stations: 9, sheer: 0.08, stern: 0.62, deckDrop: 0.02,
    profile: [[0.5, -0.12], [0.8, 0.02], [0.97, 0.13], [1, 0.22]],
    bands: [linear('#8c3a2c'), navy, white], deck: linear('#b99a74'), rail: white,
  });
  // Two saloon decks: posts divide the window strip
  const cabin = (y, z, w, h, len, posts) => {
    b.box(0, y, z, w, h, len, white, { faces: 'fklr', lo: 0.9 });
    b.box(0, y + h * 0.36, z, w + 0.012, h * 0.4, len - 0.05, glass, { faces: 'lr', lo: 0.9 });
    b.box(0, y + h * 0.36, z, w - 0.06, h * 0.4, len + 0.012, glass, { faces: 'fk', lo: 0.9 });
    for (let i = 1; i < posts; i += 1) {
      b.box(0, y + h * 0.34, z - len / 2 + (i * len) / posts, w + 0.024, h * 0.44, 0.016, white, { faces: 'lr' });
    }
    b.box(0, y + h, z, w + 0.05, 0.018, len + 0.07, white, { faces: 'fklrtb', lo: 0.72, hi: 1.03 });
  };
  cabin(0.2, -0.07, 0.4, 0.15, 1.12, 9);
  cabin(0.368, -0.12, 0.34, 0.13, 0.84, 7);
  cabin(0.516, 0.17, 0.24, 0.1, 0.2, 3);
  // Funnel, mast, lifeboats, benches
  const [fy, fz] = [0.516, -0.2];
  b.lathe(0, fz, 9, [[0.075, fy, tint(red, 0.8)], [0.072, fy + 0.1, red]]);
  b.lathe(0, fz, 9, [[0.073, fy + 0.1, white], [0.071, fy + 0.15, white]]);
  b.lathe(0, fz, 9, [[0.073, fy + 0.15, linear('#2d2a2a')], [0.069, fy + 0.2, linear('#2d2a2a')], [0, fy + 0.19, linear('#171515')]]);
  b.tube([0, 0.63, 0.12], [0, 0.86, 0.09], 0.009, 0.004, 3, white);
  b.box(0, 0.76, 0.1, 0.1, 0.008, 0.008, white, { faces: 'fkt' });
  for (const s of [-1, 1]) {
    for (const z of [-0.4, -0.02]) b.box(s * 0.155, 0.525, z, 0.05, 0.035, 0.16, linear('#d9792f'), { faces: 'fklrt', taper: 0.75 });
  }
  return b.build();
}

/** Triangular sail filled by the wind, drawn on both sides. tack is the front lower corner, clew the rear one, head the top. */
function sail(b, tack, clew, head, belly, color, n = 6) {
  const at = (i, j) => {
    const v = j / n;
    const u = i / n;
    const push = sin(u * PI * 0.92) * sin(PI * min(1, v * 0.75 + 0.22)) * (1 - v) ** 0.6 * belly;
    return [0, 1, 2].map((k) => mix(mix(tack[k], clew[k], u), head[k], v) + (k === 0 ? push : 0));
  };
  const normal = (i, j) => {
    const row = min(j, n - 0.5);
    const [p, q] = [at(max(0, i - 0.5), row), at(min(n, i + 0.5), row)];
    const [r, s] = [at(i, max(0, row - 0.5)), at(i, min(n - 0.2, row + 0.5))];
    const m = unit(cross(sub(q, p), sub(s, r)));
    return m[0] < 0 ? tint(m, -1) : m;
  };
  const back = (v) => tint(v, -1);
  for (let j = 0; j < n; j += 1) {
    // Sail panels: each shifts by a tone
    const c = tint(color, j % 2 ? 0.93 : 1.05);
    const e = tint(c, 0.9);
    for (let i = 0; i < n; i += 1) {
      const p = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      const m = [normal(i, j), normal(i + 1, j), normal(i + 1, j + 1), normal(i, j + 1)];
      const face = cross(sub(p[1], p[0]), sub(p[2], p[0]))[0] > 0 || j === n - 1 ? 1 : -1;
      const order = face > 0 ? [0, 1, 2, 3] : [3, 2, 1, 0];
      const cols = [e, e, c, c];
      const put = (list, sign) => {
        const q = list.map((k) => p[k]);
        const w = list.map((k) => (sign > 0 ? m[k] : back(m[k])));
        const shade = list.map((k) => tint(cols[k], sign > 0 ? 1 : 0.82));
        if (j === n - 1) {
          // The top row closes to a single point
          const keep = list.filter((k) => k !== 3);
          b.tri(...keep.map((k) => p[k]), keep.map((k) => tint(cols[k], sign > 0 ? 1 : 0.82)), keep.map((k) => (sign > 0 ? m[k] : back(m[k]))));
        } else b.quad(...q, shade, w);
      };
      put(order, 1);
      put([...order].reverse(), -1);
    }
  }
}

export function taskBoatModel(late) {
  const b = new Builder(161);
  const main = linear(late ? '#c23a22' : '#e8a62a');
  const jib = linear(late ? '#d8654e' : '#f4d58a');
  const spar = linear('#6b4a33');
  const cream = linear('#efe6d4');
  hull(b, {
    length: 2.3, beam: 0.76, stations: 10, sheer: 0.17, stern: 0.6, deckDrop: 0.05,
    profile: [[0.34, -0.16], [0.72, 0], [0.93, 0.17], [0.98, 0.24], [1, 0.31]],
    bands: [linear('#3d2a20'), linear('#6a4530'), linear('#7d5238'), cream], deck: linear('#b58a5e'), rail: linear('#8a5b3c'),
  });
  // Cabin and cockpit
  b.box(0, 0.26, -0.12, 0.4, 0.15, 0.62, cream, { faces: 'fklr' });
  b.box(0, 0.41, -0.12, 0.46, 0.025, 0.68, linear('#8a5b3c'), { faces: 'fklrt' });
  for (const z of [-0.28, -0.12, 0.04]) b.box(0, 0.31, z, 0.412, 0.06, 0.09, PAINT.glass, { faces: 'lr' });
  b.box(0, 0.262, -0.72, 0.36, 0.008, 0.36, linear('#5a3d2b'), { faces: 't' });
  b.tube([0, 0.27, -0.98], [0, 0.42, -0.72], 0.014, 0.01, 3, spar);
  // Mast, boom, bowsprit, shrouds
  const mast = 3.5;
  const mz = 0.3;
  b.tube([0, 0.26, mz], [0, mast, mz - 0.05], 0.036, 0.018, 6, spar);
  b.tube([0, 0.62, mz], [0.05, 0.6, -0.98], 0.022, 0.016, 4, spar);
  b.tube([0, 0.42, 0.98], [0, 0.56, 1.42], 0.022, 0.01, 4, spar);
  for (const s of [-1, 1]) b.tube([s * 0.35, 0.32, mz - 0.12], [0, 2.7, mz - 0.04], 0.005, 0.005, 3, tint(spar, 0.6));
  b.tube([0, 3.3, mz - 0.05], [0, 0.33, -1.12], 0.005, 0.005, 3, tint(spar, 0.6));
  sail(b, [0.02, 0.67, mz - 0.05], [0.05, 0.64, -0.95], [0.01, 3.38, mz - 0.08], 0.24, main, 6);
  sail(b, [0, 0.6, 1.36], [0.1, 0.62, 0.38], [0, 3.05, mz + 0.02], 0.2, jib, 5);
  // Pennant
  b.tri([0, 3.5, 0.25], [0.02, 3.44, 0.02], [0, 3.38, 0.25], main);
  b.tri([0, 3.38, 0.25], [0.02, 3.44, 0.02], [0, 3.5, 0.25], main);
  return b.build();
}

// ---------------------------------------------------------------- pier
export function pierModel(length) {
  const b = new Builder(171);
  const plank = linear('#8f7a60');
  const post = linear('#5c4c3e');
  const start = -0.45;
  const count = max(2, Math.round((length - start) / 0.15));
  const pitch = (length - start) / count;
  for (let i = 0; i < count; i += 1) {
    const k = 0.82 + b.rnd() * 0.32;
    const z = start + (i + 0.5) * pitch;
    const x = (b.rnd() - 0.5) * 0.024;
    b.box(x, 0.2 + b.rnd() * 0.006, z, 0.46 + b.rnd() * 0.03, 0.046, pitch * 0.9, [plank[0] * k, plank[1] * k * 0.99, plank[2] * k * 0.94], { faces: 'fklrt', lo: 0.6 });
  }
  for (const s of [-1, 1]) b.box(s * 0.16, 0.13, (start + length) / 2, 0.05, 0.072, length - start - 0.03, post, { faces: 'fklrb' });
  const bays = max(1, Math.round((length - 0.1) / 0.75));
  for (let i = 0; i <= bays; i += 1) {
    const z = ((length - 0.1) * i) / bays;
    for (const s of [-1, 1]) {
      const tall = i === bays || i % 2 === 0;
      const top = tall ? 0.4 : 0.24;
      const x = s * 0.25;
      b.tube([x + s * 0.03, -1, z], [x, top, z], 0.045, 0.038, 6, tint(post, 0.6), post);
      if (tall) b.lathe(x, z, 6, [[0.046, top - 0.005, plank], [0, top + 0.03, plank]]);
    }
    b.box(0, 0.08, z, 0.54, 0.05, 0.05, post, { faces: 'fkb' });
  }
  return b.build();
}
