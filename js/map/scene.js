// The map scene: connects the world computed in the worker to drawing, and clicks to the app.
// Contract: createScene(container, callbacks) → api (at the end of this file).
import * as T from '../../vendor/three.js';
import { SUN, clamp, heightAt } from './world.js';
import { cleanLayout } from './layout.js';
import { createLabels } from './labels.js';
import { createIslands } from './render/islands.js';
import { createPost } from './render/post.js';
import { createTraffic } from './render/traffic.js';
import { FOV, bindPointer, createView } from './render/view.js';
import { createWater } from './render/water.js';

const MAX_RATIO = 1.5;
const BUSY_FPS = 72;             // upper limit, so a fast screen does not tax the graphics card for nothing
const IDLE_FPS = 30;             // for sea and boats while nobody touches the map
const LOW_FPS = 20;
const LOST_MS = 8000;            // how long to wait for a lost graphics context to come back
const BUSY_MS = 1500;            // time at full speed after the last interaction

// Quality steps for cards that cannot keep up: [resolution, detail range]
const STEPS = [[1, 1], [0.86, 0.8], [0.74, 0.62], [0.62, 0.45]];

/**
 * callbacks: onNote(id), onIsland(key), onHome(), onView({ level, key }), onLayout(layout), onReady(), onError(message)
 */
export function createScene(container, callbacks = {}) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = matchMedia('(pointer: coarse)').matches;      // phones and tablets start lighter
  const shadowSize = coarse ? 2048 : 4096;
  const canvas = document.createElement('canvas');
  canvas.className = 'map-canvas';
  const renderer = new T.WebGLRenderer({ canvas, powerPreference: 'high-performance' });
  container.append(canvas);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = true;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(FOV, 1, 1, 4000);
  const sunDir = new T.Vector3(...SUN);
  const sun = new T.DirectionalLight('#ffd9a0', 4.3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(shadowSize, shadowSize);
  sun.shadow.radius = 2;
  scene.add(sun, sun.target, new T.HemisphereLight('#a9cfe0', '#7d8a6a', 1.85));

  const time = { value: 0 };
  const view = createView({ camera, reduced });
  const labels = createLabels(container, { onNote: (id) => callbacks.onNote?.(id), onIsland: (key) => callbacks.onIsland?.(key) });
  const st = { active: true, paused: false, lowPower: false, background: false, ready: false, disposed: false, lost: 0, focused: document.hasFocus() };

  let parts = null;             // { water, islands, traffic, post }: created once the noise texture arrives
  let noiseTexture = null;
  let model = null;
  let layout = null;
  let worldB = 280;
  let W = 1;
  let H = 1;
  let step = coarse ? 2 : 0;
  let ratio = STEPS[step][0];
  let selected = null;          // house
  let focusKey = null;          // island
  let results = null;
  let hovered = null;
  let previewed = null;
  let obstacles = [];
  let pointer = null;
  let lastLevel = '';
  const stats = { fps: 0, triangles: 0, ratio: 1, readyMs: 0, longest: 0 };
  const born = performance.now();

  // ---------------------------------------------------------------- world computation
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let job = 0;
  let busy = false;
  let waiting = null;           // latest request that came in while computing
  let queue = [];               // islands waiting to enter the scene, one per frame
  let finished = null;
  const fail = (message) => {
    console.error('The map could not be built:', message);
    callbacks.onError?.(message);
  };
  worker.onerror = (e) => fail(e.message || 'worker');
  worker.onmessage = ({ data }) => {
    if (st.disposed) return;
    if (data.noise) {
      const { data: bytes, size } = data.noise;
      noiseTexture = new T.DataTexture(bytes, size, size);
      noiseTexture.wrapS = noiseTexture.wrapT = T.RepeatWrapping;
      noiseTexture.minFilter = T.LinearMipmapLinearFilter;
      noiseTexture.magFilter = T.LinearFilter;
      noiseTexture.generateMipmaps = true;
      noiseTexture.anisotropy = 8;
      noiseTexture.needsUpdate = true;
      const shared = { renderer, scene, time, noise: noiseTexture, sun: sunDir, reduced };
      parts = { water: createWater(shared), islands: createIslands(shared), traffic: createTraffic(shared), post: createPost(shared) };
      parts.islands.setDetail(!st.lowPower);
      parts.islands.setReach(STEPS[step][1]);
      scene.add(parts.water.mesh);
      resize();
      return;
    }
    if (data.error) {
      busy = false;
      fail(data.error);
      return;
    }
    if (data.island) queue.push(data.island);
    if (data.done) finished = data.done;
    invalidate();
  };

  function request(next, first) {
    if (busy) {
      waiting = [next, first];
      return;
    }
    busy = true;
    model = next;
    if (first !== undefined && !layout) layout = first;
    worker.postMessage({
      id: ++job,
      input: {
        today: next.today, layout, links: next.links,
        topics: next.topics.map((t) => ({ key: t.key, middle: t.middle, notes: t.notes.map(({ id, age, links }) => ({ id, age, links })) })),
      },
    });
  }

  let warm = [];                // islands to upload to the graphics card one by one at startup
  let compiled = null;          // null → not compiled, false → compiling, true → ready
  function prepare() {
    if (compiled === null) {
      compiled = false;
      parts.post.compile(scene, camera).catch((err) => console.warn('Shader compilation:', err)).then(() => {
        compiled = true;
        invalidate();
      });
    }
    if (!compiled) return false;
    if (!warm.length) return true;
    parts.post.warm(parts.islands.groupOf(warm.shift()), scene, camera);
    return false;
  }

  /** Puts the result into the scene piece by piece; labels and boats follow once all islands are in. */
  function absorb() {
    if (!parts || !model) return false;
    if (queue.length && finished) {
      const data = queue.shift();
      const topic = model.topicByKey.get(data.key);
      parts.islands.put(data, model.noteById, finished.layout.islands[data.key].main, topic.middle);
      if (!st.ready) warm.push(data.key);
      return true;
    }
    if (!finished || queue.length) return false;
    const done = finished;
    finished = null;
    busy = false;
    const { islands, traffic, water, post } = parts;
    for (const key of done.gone) islands.remove(key);
    worldB = done.size;
    if (done.sea) water.setSea(done.sea, worldB);
    post.setFog(done.fog, worldB);
    for (const t of model.topics) islands.refresh(t.key, model.noteById, done.layout.islands[t.key].main, t.middle);
    if (done.routes) traffic.setRoutes(done.routes);
    traffic.setTasks(model.tasks, islands.live);
    traffic.setLights([...islands.live.values()].flatMap((a) => a.houses));
    labels.setIslands(model.topics, islands.live);
    labels.setTasks(traffic.tasks);
    view.setIslands([...islands.live.values()]);
    const before = JSON.stringify(cleanLayout(layout));
    layout = done.layout;
    if (JSON.stringify(cleanLayout(layout)) !== before) callbacks.onLayout?.(layout);
    shadowBox = null;
    // keep the focus: the selected note stays selected unless it was deleted
    if (selected) selected = houseOf(selected.id);
    if (focusKey && !islands.live.has(focusKey)) focusKey = null;
    hovered = null;
    view.measure(rects());
    if (!st.ready) api.focusAll(true);
    else if (selected) drawLinks();
    else traffic.setLinks(null, []);
    refreshNotes();
    if (waiting) {
      const [next, first] = waiting;
      waiting = null;
      request(next, first);
    }
    return true;
  }

  // ---------------------------------------------------------------- shadow
  let shadowBox = null;
  /** The shadow area follows the view: sharp up close, the whole world from afar. */
  function fitShadow(force) {
    const whole = worldB * 0.46;
    const want = [26, 52, 104].find((r) => r > view.goal.u * 0.95 && r < whole) ?? whole;
    const x = want === whole ? 0 : view.goal.x;
    const z = want === whole ? 0 : view.goal.z;
    if (!force && shadowBox && shadowBox.r === want && Math.hypot(shadowBox.x - x, shadowBox.z - z) < want * 0.22) return;
    shadowBox = { r: want, x, z };
    sun.target.position.set(x, 0, z);
    sun.position.set(x, 0, z).addScaledVector(sunDir, 60 + want * 1.6);
    sun.target.updateMatrixWorld();
    const c = sun.shadow.camera;
    Object.assign(c, { left: -want, right: want, top: want * 0.9, bottom: -want * 0.9, near: 1, far: 140 + want * 3.2 });
    c.updateProjectionMatrix();
    sun.shadow.bias = want < 60 ? -0.0004 : -0.0006;
    sun.shadow.normalBias = want < 60 ? 0.03 : 0.06;
    renderer.shadowMap.needsUpdate = true;
  }

  // ---------------------------------------------------------------- picking
  const v3 = new T.Vector3();
  const project = (x, y, z) => {
    v3.set(x, y, z).project(camera);
    return v3.z > 1 ? null : [((v3.x + 1) * W) / 2, ((1 - v3.y) * H) / 2];
  };
  const allHouses = () => (parts ? [...parts.islands.live.values()].flatMap((a) => a.houses) : []);
  const houseOf = (id) => {
    const note = model?.noteById.get(id);
    return parts?.islands.live.get(note?.topic)?.houses.find((e) => e.id === id) ?? null;
  };
  function inSight(e) {
    const p = camera.position;
    const y = e.y + e.height * 0.7;
    for (let i = 1; i < 26; i += 1) {
      const t = (i / 26) * 0.384;
      const x = e.x + (p.x - e.x) * t;
      const z = e.z + (p.z - e.z) * t;
      if (Math.hypot(x - e.x, z - e.z) > e.island.size) break;
      if (heightAt(e.island, x, z) > y + (p.y - y) * t + 0.05) return false;
    }
    return true;
  }
  function houseAt(x, y, reach) {
    let best = null;
    let low = Infinity;
    for (const e of allHouses()) {
      const p = project(e.x, e.y + e.height * 0.4, e.z);
      if (!p) continue;
      const size = (e.height * 0.55 * view.pixelScale()) / camera.position.distanceTo(v3.set(e.x, e.y, e.z));
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d < Math.max(reach, size) && d < low && inSight(e)) {
        low = d;
        best = e;
      }
    }
    return best;
  }
  const ray = new T.Raycaster();
  function islandAt(x, y) {
    ray.setFromCamera(new T.Vector2((x / W) * 2 - 1, 1 - (y / H) * 2), camera);
    const { origin: o, direction: d } = ray.ray;
    for (let t = Math.max(0, (12 - o.y) / Math.min(-0.001, d.y)); t < 1500; t += 0.6) {
      const py = o.y + d.y * t;
      if (py < -0.1) return null;
      const px = o.x + d.x * t;
      const pz = o.z + d.z * t;
      for (const a of parts.islands.live.values()) {
        if (Math.abs(px - a.x) < a.size / 2 && Math.abs(pz - a.z) < a.size / 2 && heightAt(a, px, pz) > Math.max(py, 0.05)) return a;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- labels
  const rects = () => obstacles.filter((e) => e.isConnected && e.offsetWidth).map((e) => e.getBoundingClientRect());
  function refreshNotes() {
    let list = [];
    if (results) list = results.map(houseOf).filter(Boolean).slice(0, 8);
    else if (selected) list = [selected, ...neighborsOf(selected).slice(0, view.narrow() ? 3 : 6)];
    else if (focusKey) {
      list = [...(parts?.islands.live.get(focusKey)?.houses ?? [])]
        .sort((a, b) => b.note.links - a.note.links || a.age - b.age).slice(0, view.narrow() ? 3 : 6);
    }
    for (const e of [hovered, previewed]) if (e && !list.includes(e)) list = [e, ...list];
    labels.setNotes(list, selected?.id);
    invalidate();
  }
  const neighborsOf = (e) => model.neighbors(e.id).map((n) => houseOf(n.id)).filter(Boolean);
  const drawLinks = () => parts.traffic.setLinks(selected, neighborsOf(selected), reduced || st.paused);
  function reportView() {
    const level = selected ? 'note' : focusKey ? 'island' : view.goal.u < view.widest * 0.7 ? 'free' : 'all';
    const sign = `${level} ${selected?.id ?? focusKey ?? ''}`;
    if (sign === lastLevel) return;
    lastLevel = sign;
    callbacks.onView?.({ level, key: selected?.id ?? focusKey ?? null });
  }

  // ---------------------------------------------------------------- loop
  let frame = 0;
  let last = 0;
  let lastInput = 0;
  let dirty = true;
  const slow = { sum: 0, n: 0, wait: 4000, until: 0 };
  let capturing = null;         // { time }: capture mode, frames are drawn only on request
  const still = () => !capturing && (st.paused || reduced);
  const visible = () => !capturing && !st.disposed && !st.lost && st.active && !document.hidden && (st.focused || st.background || !st.ready || performance.now() - lastInput < 3000);
  function invalidate() {
    dirty = true;
    wake();
  }
  function wake() {
    if (!frame && visible()) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  const touched = () => {
    lastInput = performance.now();
    invalidate();
  };

  /** At most two frames wait on the card; a longer queue makes the map jump. */
  const gl = renderer.getContext();
  const fences = [];
  function cardBusy() {
    const stuck = performance.now() - last > 500;
    while (fences.length && (stuck || gl.getSyncParameter(fences[0], gl.SYNC_STATUS) === gl.SIGNALED)) gl.deleteSync(fences.shift());
    return fences.length > 1;
  }

  function tick(now) {
    frame = 0;
    if (!visible()) return;
    const busyNow = view.moving || now - lastInput < BUSY_MS || !st.ready;
    const limit = st.lowPower ? (busyNow ? 30 : LOW_FPS) : busyNow ? BUSY_FPS : IDLE_FPS;
    if (st.ready && !queue.length && (now - last < 1000 / limit - 3 || cardBusy())) {
      frame = requestAnimationFrame(tick);
      return;
    }
    const gap = (now - last) / 1000;
    const dt = Math.min(0.05, gap);
    last = now;
    const worked = absorb();
    const drawing = parts && (st.ready || (!busy && model));
    if (drawing && !queue.length && !worked && (st.ready || prepare())) {
      draw(dt);
      if (busyNow && !worked && st.ready) adapt(gap);
      if (!st.ready) {
        st.ready = true;
        stats.readyMs = performance.now() - born;
        callbacks.onReady?.();
      }
    }
    stats.longest = Math.max(stats.longest, performance.now() - now);
    if (!still() || view.moving || dirty || queue.length || finished || !st.ready) frame = requestAnimationFrame(tick);
  }

  /** Lowers resolution and detail range together when frames are late, raises them again after a calm while. */
  function adapt(gap) {
    if (st.lowPower) return;
    slow.sum += Math.min(gap, 0.1);          // one hiccup must not spoil the average
    slow.n += 1;
    if (slow.n < 50 && slow.sum < 1) return;
    const mean = slow.sum / slow.n;
    stats.fps = Math.round(1 / mean);
    slow.sum = 0;
    slow.n = 0;
    const now = performance.now();
    if (mean > 1 / 50 && step < STEPS.length - 1) {
      setStep(step + (mean > 1 / 28 ? 2 : 1));
      slow.wait = Math.min(slow.wait * 2, 20000);
      slow.until = now + slow.wait;
    } else if (mean < 1 / 57 && step > 0 && now > slow.until) {
      setStep(step - 1);
      slow.until = now + slow.wait;
    }
  }
  function setStep(next) {
    step = Math.min(next, STEPS.length - 1);
    ratio = STEPS[step][0];
    parts.islands.setReach(STEPS[step][1]);
    resize();
  }

  function draw(dt) {
    dirty = false;
    if (!still() && !capturing) time.value += dt;
    const { islands, traffic, post } = parts;
    view.update(dt, (x, z) => {
      for (const a of islands.live.values()) if (Math.abs(x - a.x) < a.size / 2 && Math.abs(z - a.z) < a.size / 2) return heightAt(a, x, z);
      return 0;
    });
    const growing = islands.grow(dt);
    const changed = islands.update(camera.position);
    fitShadow(growing);
    if (changed) renderer.shadowMap.needsUpdate = true;
    traffic.update(dt, camera.position, view.now.u, Boolean(selected));

    // fog clears over the place in focus; haze distance follows the view
    const clear = post.uniforms.clear.value;
    const at = selected ?? islands.live.get(focusKey);
    const k = still() ? 1 : 1 - Math.exp(-dt * 2);
    clear.w += ((at && view.goal.u < view.widest * 0.6 ? 0.86 : 0) - clear.w) * k;
    if (at) {
      clear.x += (at.x - clear.x) * k;
      clear.y += (at.z - clear.y) * k;
      clear.z += ((selected ? 13 : at.r * 1.7) - clear.z) * k;
    }
    post.uniforms.haze.value.set(Math.max(82, view.now.u), Math.max(150, view.now.u * (W / H < 0.8 ? 1.3 : 1.05)));

    if (pointer && !view.dragging) {
      const e = houseAt(...pointer, 14);
      pointer = null;
      canvas.classList.toggle('is-over', Boolean(e));
      if (e !== hovered) {
        hovered = e;
        refreshNotes();
      }
    }
    stats.triangles = post.render(scene, camera);
    if (!capturing) fences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
    gl.flush();
    stats.ratio = ratio;
    labels.place({ W, H, project, distance: view.now.u, widest: view.widest, yaw: view.now.yaw, target: view.now, focusKey: selected?.island.key ?? focusKey, reading: Boolean(selected) });
    reportView();
  }

  // ---------------------------------------------------------------- capture
  const settled = () => st.ready && !busy && !queue.length && !finished;
  async function settle() {
    while (!settled()) {
      if (st.disposed) throw new Error('The map was closed during capture');
      if (st.ready) absorb();
      await new Promise((resolve) => { setTimeout(resolve, 4); });
    }
  }
  /**
   * Frame by frame recording. Water, boats and camera flights run on the given time instead of the clock,
   * so the same calls always give the same pictures. Times must not decrease.
   */
  const capture = {
    /** Waits until the map is ready, ends running camera flights and stops the normal loop. */
    async start() {
      await settle();
      if (capturing) return;
      cancelAnimationFrame(frame);
      frame = 0;
      capturing = { time: 0, step };
      pointer = null;
      hovered = null;
      setStep(0);
      view.go({}, true);
      refreshNotes();
      // no trace of earlier views: fog, shadow area and running fades start from their settled state
      parts.post.uniforms.clear.value.set(0, 0, 16, 0);
      shadowBox = null;
      time.value = 0;
      draw(10);
    },
    /** Draws the moment `seconds` after start(). When it resolves the picture is on the canvas; read it in the same task. */
    async frame(seconds) {
      if (!capturing) throw new Error('Call capture.start() first');
      await settle();
      const dt = Math.max(0, seconds - capturing.time);
      capturing.time = Math.max(seconds, capturing.time);
      time.value = capturing.time;
      draw(dt);
    },
    stop() {
      if (!capturing) return;
      const before = capturing.step;
      capturing = null;
      setStep(before);
      wake();
    },
  };

  // ---------------------------------------------------------------- window and input
  function resize() {
    W = Math.max(1, container.clientWidth);
    H = Math.max(1, container.clientHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio, st.lowPower ? 1 : MAX_RATIO) * (st.lowPower ? 0.8 : ratio));
    renderer.setSize(W, H, false);
    view.resize(W, H);
    if (parts) {
      const size = renderer.getDrawingBufferSize(new T.Vector2());
      parts.post.setSize(size.x, size.y);
      parts.traffic.setPointScale(size.y / (2 * Math.tan((FOV / 2) * (Math.PI / 180))));
    }
    invalidate();
  }
  /** After a resize or a restored context the canvas is empty; an unfocused window gets no next frame, so draw here. */
  function drawOnce() {
    if (st.ready && !visible() && !st.disposed && st.active && !st.lost && !document.hidden) draw(0);
  }
  function onResize() {
    resize();
    labels.setObstacles(rects());
    labels.remeasure();
    if (!st.ready) return;
    if (!selected && !focusKey && lastLevel.startsWith('all')) view.toAll(rects(), true);
    else view.measure(rects());
    drawOnce();
  }
  const unbind = bindPointer(canvas, container, view, {
    onMove: touched,
    onHover: (x, y) => { pointer = [x, y]; touched(); },
    onLeave: () => { pointer = null; if (hovered) { hovered = null; refreshNotes(); } },
    onPick: (x, y, touch) => {
      touched();
      if (!st.ready) return;
      const e = houseAt(x, y, touch ? 24 : 18);
      if (e) callbacks.onNote?.(e.id);
      else {
        const a = islandAt(x, y);
        if (a && (a.key !== focusKey || selected)) callbacks.onIsland?.(a.key);
      }
    },
  });
  const KEYS = {
    ArrowLeft: () => view.turn(-0.18, 0), ArrowRight: () => view.turn(0.18, 0), ArrowUp: () => view.turn(0, 0.1), ArrowDown: () => view.turn(0, -0.1),
    'Shift+ArrowLeft': () => view.pan(90, 0), 'Shift+ArrowRight': () => view.pan(-90, 0), 'Shift+ArrowUp': () => view.pan(0, 90), 'Shift+ArrowDown': () => view.pan(0, -90),
    '+': () => view.zoom(0.8), '=': () => view.zoom(0.8), '-': () => view.zoom(1.25),
  };
  const onKey = (e) => {
    if (!st.active || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const t = e.target;
    if (t !== document.body && t !== canvas && !(t instanceof Element && t.closest('.map-labels'))) return;
    const move = KEYS[e.shiftKey && e.key.startsWith('Arrow') ? `Shift+${e.key}` : e.key];
    if (!move) return;
    e.preventDefault();
    move();
    touched();
  };
  const onFocus = () => { st.focused = true; wake(); };
  const onBlur = () => { st.focused = false; };
  const onVisible = () => wake();
  // a driver update or sleep can drop the context; three.js uploads everything again when it returns
  const onLost = (e) => {
    e.preventDefault();
    fences.length = 0;
    st.lost = setTimeout(() => fail('The graphics context was lost and did not come back.'), LOST_MS);
  };
  const onRestored = () => {
    clearTimeout(st.lost);
    st.lost = 0;
    renderer.shadowMap.needsUpdate = true;
    resize();
    drawOnce();
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', onKey);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisible);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  const api = {
    setData(next, first) {
      request(next, first);
      invalidate();
    },
    focusAll(snap = false) {
      selected = null;
      focusKey = null;
      parts?.traffic.setLinks(null, []);
      labels.setObstacles(rects());
      view.toAll(rects(), snap || reduced);
      refreshNotes();
      touched();
    },
    focusIsland(key) {
      const a = parts?.islands.live.get(key);
      if (!a) return;
      selected = null;
      focusKey = key;
      parts.traffic.setLinks(null, []);
      view.toIsland(a);
      refreshNotes();
      touched();
    },
    focusNote(id) {
      const e = houseOf(id);
      if (!e) return;
      selected = e;
      focusKey = e.island.key;
      view.toHouse(e, e.island.houses);
      drawLinks();
      refreshNotes();
      touched();
    },
    preview(id) {
      previewed = id ? houseOf(id) : null;
      refreshNotes();
    },
    setResults(ids) {
      results = ids;
      refreshNotes();
    },
    setInsets(v) {
      view.setInsets(v);
      labels.setObstacles(rects());
      if (st.ready && (selected || focusKey)) view.recenter();
      touched();
    },
    setObstacles(list) {
      obstacles = list;
      labels.setObstacles(rects());
      invalidate();
    },
    zoom(f) { view.zoom(1 / f); touched(); },
    setActive(on) { st.active = Boolean(on); if (on) onResize(); },
    setPaused(on) { st.paused = Boolean(on); invalidate(); },
    setBackground(on) { st.background = Boolean(on); wake(); },
    setLowPower(on) {
      st.lowPower = Boolean(on);
      parts?.islands.setDetail(!on);
      const size = on ? 2048 : shadowSize;
      if (sun.shadow.mapSize.x !== size) {
        sun.shadow.mapSize.set(size, size);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
        shadowBox = null;
      }
      resize();
    },
    resize: onResize,
    stats: () => ({ ...stats, notes: allHouses().length, islands: parts?.islands.live.size ?? 0, distance: view.now.u, memory: { ...renderer.info.memory } }),
    /** For scripts: where a house is on screen. */
    screenOf(id) { const e = houseOf(id); return e ? project(e.x, e.y + e.height * 0.4, e.z) : null; },
    capture,
    dispose() {
      st.disposed = true;
      cancelAnimationFrame(frame);
      worker.terminate();
      unbind();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisible);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      clearTimeout(st.lost);
      labels.dispose();
      if (parts) for (const p of Object.values(parts)) p.dispose();
      noiseTexture?.dispose();
      sun.shadow.map?.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
  resize();
  // recording scripts drive the scene through this handle
  if (new URLSearchParams(location.search).has('capture')) globalThis.__scene = api;
  return api;
}
