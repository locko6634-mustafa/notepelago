// Keeps the world computation off the main thread.
// Posts { noise } on start, then for each { id, input }: { id, island }* and { id, done } (or { id, error }).
import { buildNoiseTile, createWorld } from './world.js';

/** Paths and yards: single channel mask, white on black. */
function drawMask(a, size) {
  const g = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
  const s = size / a.size;
  const at = ([x, z]) => [(x - a.x0) * s, (z - a.z0) * s];
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  for (const { pts, wide } of a.paths) {
    const p = pts.map(at);
    g.lineWidth = s * (wide ? 0.42 : 0.26);
    g.beginPath();
    g.moveTo(...p[0]);
    for (let i = 1; i < p.length - 1; i += 1) g.quadraticCurveTo(...p[i], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
    g.lineTo(...p[p.length - 1]);
    g.stroke();
  }
  g.globalAlpha = 0.75;
  for (const e of a.houses) {
    g.beginPath();
    g.arc(...at([e.x, e.z]), s * (e.main ? 1.15 : 0.62), 0, 7);
    g.fill();
  }
  const rgba = g.getImageData(0, 0, size, size).data;
  const out = new Uint8Array(size * size);
  for (let k = 0; k < out.length; k += 1) out[k] = rgba[k * 4];
  return out;
}

const tile = buildNoiseTile();
self.postMessage({ noise: tile }, [tile.data.buffer]);

let current = 0;
const build = createWorld({
  drawMask,
  onIsland(island) {
    const { position, normal, color, near, far } = island.ground;
    self.postMessage({ id: current, island },
      [island.h, island.houses, island.mask, position, normal, color, near, far, ...island.plants].map((v) => v.buffer));
  },
});

self.onmessage = ({ data }) => {
  current = data.id;
  try {
    const done = build(data.input);
    self.postMessage({ id: current, done }, [done.sea?.data.buffer, done.fog.data.buffer].filter(Boolean));
  } catch (err) {
    self.postMessage({ id: current, error: String(err?.stack || err) });
  }
};
