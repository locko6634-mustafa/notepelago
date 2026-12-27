// Camera: focus on all islands, one island or a house; turn, zoom, pan, keyboard. Movement is eased.
import * as T from '../../../vendor/three.js';
import { clamp, heightAt } from '../world.js';

export const FOV = 34;
const TAN = Math.tan((FOV / 2) * (Math.PI / 180));
const PITCH = [0.13, 1.35];
const CLOSEST = 7;

export function createView({ camera, reduced }) {
  const now = { x: 0, y: 0, z: 0, u: 200, yaw: 0, pitch: 0.62, shiftX: 0, shiftY: 0 };
  const goal = { ...now };
  const insets = { left: 0, right: 0, bottom: 0 };
  let W = 1;
  let H = 1;
  let bounds = { x0: -10, x1: 10, z0: -10, z1: 10 };
  let islands = [];
  let widest = 200;
  let dragging = false;
  let moving = 1;

  const narrow = () => W <= 760;
  const shift = () => ({ shiftX: (insets.right - insets.left) / 2, shiftY: insets.bottom / 2 });
  function place(cam, v) {
    const c = Math.cos(v.pitch);
    cam.position.set(v.x + Math.sin(v.yaw) * c * v.u, v.y + Math.sin(v.pitch) * v.u, v.z + Math.cos(v.yaw) * c * v.u);
    cam.lookAt(v.x, v.y, v.z);
  }

  /** The closest view that fits all islands without hiding one under a fixed panel. */
  function overview(obstacles) {
    const portrait = W / H < 0.8;
    const base = {
      x: (bounds.x0 + bounds.x1) / 2, y: 0, z: (bounds.z0 + bounds.z1) / 2,
      yaw: portrait ? -Math.PI / 2 : 0, pitch: portrait ? 0.95 : 0.62,
    };
    const probe = new T.PerspectiveCamera(FOV, W / H, 1, 4000);
    const p = new T.Vector3();
    const top = portrait ? 118 : 70;
    const fits = (sx, sy) => islands.every((a) => [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]].every(([i, j]) => {
      p.set(a.x + i * a.r, 0, a.z + j * a.r).project(probe);
      const x = ((p.x + 1) / 2) * W + sx;
      const y = ((1 - p.y) / 2) * H + sy;
      return x > 12 && x < W - 12 && y > top && y < H - 12 && !obstacles.some((o) => x > o.left - 8 && x < o.right + 8 && y > o.top - 8 && y < o.bottom + 8);
    }));
    for (let u = 60; u < 2400; u *= 1.03) {
      place(probe, { ...base, u });
      probe.updateMatrixWorld();
      for (const sx of narrow() ? [0] : [0, 0.05, 0.1, 0.15]) {
        for (const sy of [0, 0.05, -0.05, -0.1, 0.1]) if (fits(sx * W, sy * H)) return { ...base, u, shiftX: -sx * W, shiftY: -sy * H };
      }
    }
    return { ...base, u: 2400, shiftX: 0, shiftY: 0 };
  }

  const api = {
    now,
    goal,
    get widest() { return widest; },
    get moving() { return moving > 0.0004 || dragging; },
    get dragging() { return dragging; },
    narrow,
    setIslands(list) {
      islands = list;
      const edge = (f) => Math.max(...list.map(f));
      bounds = { x0: -edge((a) => a.r - a.x), x1: edge((a) => a.x + a.r), z0: -edge((a) => a.r - a.z), z1: edge((a) => a.z + a.r) };
    },
    resize(w, h) {
      W = w;
      H = h;
      camera.aspect = w / h;
    },
    setInsets(v) {
      Object.assign(insets, { left: 0, right: 0, bottom: 0 }, v);
    },
    go(target, snap = reduced) {
      Object.assign(goal, target);
      while (goal.yaw - now.yaw > Math.PI) goal.yaw -= 2 * Math.PI;
      while (goal.yaw - now.yaw < -Math.PI) goal.yaw += 2 * Math.PI;
      if (snap) Object.assign(now, goal);
      moving = 1;
    },
    toAll(obstacles, snap) {
      const v = overview(obstacles);
      widest = v.u;
      api.go(v, snap);
    },
    measure(obstacles) { widest = overview(obstacles).u; },
    toIsland(a) {
      api.go({ x: a.x, y: 1.2, z: a.z + a.r * 0.12, u: Math.max(26, a.r * (narrow() ? 6.4 : 4.1)), yaw: 0.28, pitch: 0.52, ...shift() });
    },
    /** Approaches a house from a side where no hill or other house blocks it. */
    toHouse(h, others) {
      let yaw = 0;
      let low = Infinity;
      const outward = clamp((h.x - h.island.x) / h.island.r, -1, 1) * 0.6;
      for (let q = -1.5; q <= 1.5; q += 0.15) {
        const c = Math.cos(q);
        const s = Math.sin(q);
        let cost = Math.abs(q - outward) * 0.8;
        for (const o of others) {
          if (o === h) continue;
          const ex = o.x - h.x;
          const ez = o.z - h.z;
          const front = ex * s + ez * c;
          const side = Math.abs(ex * c - ez * s);
          if (front > 0 && front < 7 && side < 1.5) cost += (1.5 - side) * Math.max(0, o.y + o.height - h.y - front * 0.55) * 1.6;
        }
        for (let r = 1.5; r < 9; r += 1) cost += Math.max(0, heightAt(h.island, h.x + s * r, h.z + c * r) - h.y - 0.4 - r * 0.5) * 2;
        if (cost < low) {
          low = cost;
          yaw = q;
        }
      }
      api.go({ x: h.x, y: h.y + 0.6, z: h.z, u: narrow() ? 23 : 20, yaw, pitch: 0.46, ...shift() });
    },
    recenter() { api.go(shift()); },
    zoom(f) { goal.u = clamp(goal.u * f, CLOSEST, widest * 1.6); moving = 1; },
    turn(dYaw, dPitch) { goal.yaw += dYaw; goal.pitch = clamp(goal.pitch + dPitch, ...PITCH); moving = 1; },
    pan(dx, dy) {
      const m = now.u * 0.0011;
      const c = Math.cos(now.yaw);
      const s = Math.sin(now.yaw);
      goal.x = clamp(goal.x - (dx * c + dy * s * 1.6) * m, bounds.x0, bounds.x1);
      goal.z = clamp(goal.z - (-dx * s + dy * c * 1.6) * m, bounds.z0, bounds.z1);
      moving = 1;
    },
    drag(on) { dragging = on; },
    update(dt, ground) {
      const k = reduced ? 1 : 1 - Math.exp(-dt * 3.4);
      const fast = 1 - Math.exp(-dt * 16);
      let left = 0;
      for (const i in goal) {
        const d = goal[i] - now[i];
        left = Math.max(left, Math.abs(d) / (i === 'yaw' || i === 'pitch' ? 1 : i.startsWith('shift') ? W : now.u));
        now[i] += d * (dragging && (i === 'yaw' || i === 'pitch') ? fast : k);
      }
      moving = left;
      if (!api.moving) Object.assign(now, goal);
      place(camera, now);
      const g = ground(camera.position.x, camera.position.z);
      if (camera.position.y < g + 1.6) {
        camera.position.y = g + 1.6;
        camera.lookAt(now.x, now.y, now.z);
      }
      camera.near = clamp(now.u * 0.05, 0.3, 4);
      camera.setViewOffset(W, H, now.shiftX, now.shiftY, W, H);
      camera.updateMatrixWorld();
    },
    pixelScale: () => H / (2 * TAN),
  };
  return api;
}

/**
 * Mouse, touch and wheel. One finger or the left button turns, two fingers pan and pinch, the right button pans.
 * A short press is `onPick`, any movement `onMove`. Touches that start on a label also move the map
 * (`surface` holds canvas and labels); a tap there stays a click on the label.
 */
export function bindPointer(el, surface, view, { onPick, onMove, onHover, onLeave }) {
  const touches = new Map();
  let start = null;
  let spread = 0;
  const down = (e) => {
    const onLabel = e.target !== el;
    if (onLabel && !(e.pointerType === 'touch' && e.target.closest?.('.map-label'))) return;
    if (!onLabel) el.setPointerCapture(e.pointerId);
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    start = { far: 0, pan: e.button === 2 || e.shiftKey, pick: !onLabel && touches.size === 1 };
    spread = 0;
    view.drag(true);
    onMove();
  };
  const move = (e) => {
    const last = touches.get(e.pointerId);
    if (!start || !last) {
      if (!start && e.target === el) onHover(e.clientX, e.clientY);
      return;
    }
    const dx = e.clientX - last[0];
    const dy = e.clientY - last[1];
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    start.far += Math.abs(dx) + Math.abs(dy);
    if (start.far > 5) el.classList.add('is-dragging');
    if (touches.size > 1) {
      const [a, b] = [...touches.values()];
      const l = Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]));
      if (spread) view.zoom(spread / l);
      spread = l;
      view.pan(dx / 2, dy / 2);
    } else if (start.pan) view.pan(dx, dy);
    else view.turn(-dx * 0.0045, dy * 0.0035);
    onMove();
  };
  const up = (e) => {
    if (!touches.delete(e.pointerId)) return;
    spread = 0;
    if (touches.size) return;
    const touch = e.pointerType === 'touch';
    const tap = start.pick && start.far < (touch ? 14 : 6) && e.type === 'pointerup' && e.button === 0;
    start = null;
    view.drag(false);
    el.classList.remove('is-dragging');
    if (tap) onPick(e.clientX, e.clientY, touch);
  };
  const wheel = (e) => {
    e.preventDefault();
    const lines = e.deltaMode === 1 ? 32 : 1;
    view.zoom(Math.exp(clamp(e.deltaY * lines, -120, 120) * 0.0012));
    onMove();
  };
  const noMenu = (e) => e.preventDefault();
  const list = [
    [surface, 'pointerdown', down], [surface, 'pointermove', move], [surface, 'pointerup', up], [surface, 'pointercancel', up],
    [el, 'pointerleave', onLeave], [el, 'contextmenu', noMenu], [el, 'wheel', wheel, { passive: false }],
  ];
  for (const [target, type, fn, options] of list) target.addEventListener(type, fn, options);
  return () => { for (const [target, type, fn] of list) target.removeEventListener(type, fn); };
}
