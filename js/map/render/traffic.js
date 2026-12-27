// Movement at sea: ferries between islands (strong ties), sailing boats at the harbours (coming tasks),
// lights of fresh houses, link threads of the selected note.
import * as T from '../../../vendor/three.js';
import { clamp, ease, staleness } from '../world.js';
import { ferryModel, taskBoatModel } from '../models.js';

const TASK_DAYS = 60;       // tasks further away than this do not show at sea
const dummy = new T.Object3D();

function strip(points, width) {
  const n = points.length / 2;
  const position = [];
  const along = [];
  const normal = [];
  const index = [];
  let s = 0;
  for (let i = 0; i < n; i += 1) {
    const x = points[i * 2];
    const z = points[i * 2 + 1];
    const a = Math.max(0, i - 1) * 2;
    const b = Math.min(n - 1, i + 1) * 2;
    let dx = points[b] - points[a];
    let dz = points[b + 1] - points[a + 1];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    if (i) s += Math.hypot(x - points[i * 2 - 2], z - points[i * 2 - 1]);
    for (const side of [-1, 1]) {
      position.push(x, 0.045, z);
      normal.push(-dz * width, dx * width);
      along.push(s, side);
    }
    if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(position, 3));
  g.setAttribute('along', new T.Float32BufferAttribute(along, 2));
  g.setAttribute('across', new T.Float32BufferAttribute(normal, 2));
  g.setIndex(index);
  g.computeBoundingSphere();
  g.boundingSphere.radius += 3;
  return g;
}

export function createTraffic({ scene, noise, time }) {
  const boat = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide });
  const routeMaterial = new T.ShaderMaterial({
    transparent: true, depthWrite: false, side: T.DoubleSide,
    uniforms: { t: time, N: { value: noise }, width: { value: 1 } },
    vertexShader: `
      attribute vec2 along, across;
      uniform float width;
      varying vec2 u;
      varying vec3 w;
      void main() {
        u = along;
        w = position + vec3(across.x, 0., across.y) * along.y * width;
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.);
      }`,
    fragmentShader: `
      uniform float t;
      uniform sampler2D N;
      varying vec2 u;
      varying vec3 w;
      void main() {
        float k = texture2D(N, w.xz * .12 + t * .004).r;
        float edge = smoothstep(1., .45, abs(u.y));
        float dash = smoothstep(.55, .42, abs(fract(u.x * .62) - .5) * 2.);
        gl_FragColor = vec4(.90, .96, .93, edge * dash * (.35 + .7 * k) * .72);
      }`,
  });
  const wakeGeometry = new T.PlaneGeometry(1, 1, 1, 8).rotateX(-Math.PI / 2);
  {
    const p = wakeGeometry.attributes.position;
    for (let i = 0; i < p.count; i += 1) p.setX(i, p.getX(i) * (0.35 + 1.3 * (0.5 + p.getZ(i))));
  }
  const wakeMaterial = new T.ShaderMaterial({
    transparent: true, depthWrite: false, side: T.DoubleSide,
    vertexShader: 'varying vec2 u; void main() { u = uv; gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.); }',
    fragmentShader: `
      varying vec2 u;
      void main() {
        float k = abs(u.x - .5) * 2.;
        float a = (smoothstep(.45, .85, k) * smoothstep(1., .85, k) * .9 + .25 * (1. - k)) * pow(clamp(u.y, 0., 1.), 1.6);
        gl_FragColor = vec4(.93, .97, .95, a * .8);
      }`,
  });
  const lightMaterial = new T.ShaderMaterial({
    transparent: true, depthWrite: false, blending: T.AdditiveBlending, uniforms: { scale: { value: 900 } },
    vertexShader: `
      attribute float power;
      uniform float scale;
      varying float g;
      void main() {
        g = power;
        vec4 v = modelViewMatrix * vec4(position, 1.);
        v.z += .8;
        gl_Position = projectionMatrix * v;
        gl_PointSize = power * scale * 3.4 / -v.z;
        g *= mix(.38, 1., smoothstep(16., 70., -v.z));      // up close it must not drown the colour of the house
      }`,
    fragmentShader: `
      varying float g;
      void main() {
        float a = max(0., 1. - length(gl_PointCoord - .5) * 2.);
        gl_FragColor = vec4(vec3(1., .55, .17) * a * a * a * g * .95, 1.);
      }`,
  });
  const linkMaterial = new T.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { t: time, a: { value: 0 } },
    vertexShader: 'attribute float along; varying float u; void main() { u = along; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform float t, a; varying float u; void main() { gl_FragColor = vec4(vec3(1.9, 1.0, .2) * (.75 + .25 * sin(u * 3. - t * 3.)), a); }',
  });

  const models = { ferry: ferryModel(), late: taskBoatModel(true), soon: taskBoatModel(false) };
  let routes = [];
  let ferries = [];
  let ferryMesh = null;
  let wakes = null;
  let tasks = [];
  const taskMeshes = {};
  let lights = null;
  let links = null;

  const instanced = (geometry, material, n) => {
    const m = new T.InstancedMesh(geometry, material, Math.max(1, n));
    m.count = n;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(T.DynamicDrawUsage);
    scene.add(m);
    return m;
  };
  const drop = (m) => { if (m) { scene.remove(m); m.dispose?.(); } };
  const rebuildWakes = () => { drop(wakes); wakes = instanced(wakeGeometry, wakeMaterial, ferries.length + tasks.length); };

  function along(r, s) {
    let lo = 1;
    let hi = r.total.length - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (r.total[m] < s) lo = m + 1;
      else hi = m;
    }
    const t = clamp((s - r.total[lo - 1]) / (r.total[lo] - r.total[lo - 1] || 1));
    const p = r.points;
    return [p[lo * 2 - 2] + (p[lo * 2] - p[lo * 2 - 2]) * t, p[lo * 2 - 1] + (p[lo * 2 + 1] - p[lo * 2 - 1]) * t];
  }

  return {
    get tasks() { return tasks; },
    setRoutes(list) {
      for (const r of routes) {
        scene.remove(r.mesh);
        r.mesh.geometry.dispose();
      }
      ferries = [];
      routes = list.map((r, i) => {
        const total = [0];
        for (let k = 1; k < r.points.length / 2; k += 1) total.push(total[k - 1] + Math.hypot(r.points[k * 2] - r.points[k * 2 - 2], r.points[k * 2 + 1] - r.points[k * 2 - 1]));
        const mesh = new T.Mesh(strip(r.points, Math.min(0.34, 0.07 + 0.055 * Math.log2(1 + r.count))), routeMaterial);
        scene.add(mesh);
        const route = { ...r, total, length: total.at(-1), mesh };
        const n = r.count > 6 ? 2 : 1;
        for (let k = 0; k < n; k += 1) ferries.push({ route, start: ((k + 0.35) / n) * 2 * route.length, speed: 0.75 + ((i * 7 + k * 3) % 10) * 0.03 });
        return route;
      });
      drop(ferryMesh);
      ferryMesh = instanced(models.ferry, boat, ferries.length);
      rebuildWakes();
    },
    /** Tasks share one boat per island, late ones another. Shelved tasks get none. */
    setTasks(list, islands) {
      const groups = new Map();
      for (const t of list) {
        const island = islands.get(t.note.topic);
        if (!island || t.shelved || t.days === null || t.days > TASK_DAYS) continue;
        const { late } = t;
        const key = `${island.key}\n${late}`;
        if (!groups.has(key)) groups.set(key, { key, island, late, days: t.days, list: [] });
        groups.get(key).list.push(t);
      }
      tasks = [...groups.values()].map((g) => {
        const p = g.island.pierData;
        const out = 1.7 + Math.min(g.days, 14) * 0.95;                        // comes closer to the harbour as the day approaches
        const at = g.late
          ? [p.x + p.c * p.length * 0.75 - p.d * 0.95, p.z + p.d * p.length * 0.75 + p.c * 0.95]
          : [p.endX + p.c * out, p.endZ + p.d * out];
        return { ...g, x: at[0], z: at[1], turn: Math.atan2(-p.c, -p.d) + (g.late ? 0 : 0.35) };
      });
      for (const kind of ['late', 'soon']) {
        drop(taskMeshes[kind]);
        taskMeshes[kind] = instanced(models[kind], boat, tasks.filter((t) => t.late === (kind === 'late')).length);
      }
      rebuildWakes();
    },
    setLights(houses) {
      const lit = houses.map((h) => ({ h, power: (1 - ease(0, 0.42, staleness(h.age))) ** 1.2 })).filter((l) => l.power > 0.01);
      if (lights) {
        scene.remove(lights);
        lights.geometry.dispose();
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(lit.flatMap(({ h }) => [h.x, h.y + 0.45, h.z]), 3));
      g.setAttribute('power', new T.Float32BufferAttribute(lit.map((l) => l.power), 1));
      lights = new T.Points(g, lightMaterial);
      lights.frustumCulled = false;
      scene.add(lights);
    },
    setPointScale(v) { lightMaterial.uniforms.scale.value = v; },
    /** Glowing threads from the selected house to the houses it links to. */
    setLinks(from, list, instant) {
      if (links) {
        scene.remove(links);
        links.geometry.dispose();
        links = null;
      }
      if (!from || !list.length) return;
      const position = [];
      const alongs = [];
      const index = [];
      for (const to of list) {
        const d = Math.hypot(to.x - from.x, to.z - from.z);
        const arc = Math.max(from.y, to.y) + 1.2 + Math.min(d * 0.34, 3 + d * 0.12);
        const curve = new T.QuadraticBezierCurve3(new T.Vector3(from.x, from.y + from.height * 0.9, from.z),
          new T.Vector3((from.x + to.x) / 2, arc, (from.z + to.z) / 2), new T.Vector3(to.x, to.y + to.height, to.z));
        const tube = new T.TubeGeometry(curve, 36, 0.022 + d * 0.0009, 5);
        const base = position.length / 3;
        for (const v of tube.attributes.position.array) position.push(v);
        for (let i = 0; i < tube.attributes.uv.count; i += 1) alongs.push(tube.attributes.uv.getX(i) * d);
        for (const i of tube.index.array) index.push(i + base);
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(position, 3));
      g.setAttribute('along', new T.Float32BufferAttribute(alongs, 1));
      g.setIndex(index);
      links = new T.Mesh(g, linkMaterial);
      links.frustumCulled = false;
      linkMaterial.uniforms.a.value = instant ? 1 : 0;
      scene.add(links);
    },
    update(dt, camera, distance, hideNear) {
      const t = time.value;
      routeMaterial.uniforms.width.value = clamp(distance / 130, 0.22, 1.5);
      if (links) linkMaterial.uniforms.a.value = Math.min(1, linkMaterial.uniforms.a.value + dt * 1.6);
      const size = clamp(distance / 95, 0.62, 1.15);
      ferries.forEach((f, i) => {
        const L = f.route.length;
        const s = (f.start + t * f.speed) % (2 * L);
        const back = s > L;
        const k = back ? 2 * L - s : s;
        const step = back ? -1.2 : 1.2;
        const p = along(f.route, k);
        const q = along(f.route, clamp(k + step, 0, L));
        const r = along(f.route, clamp(k - step, 0, L));
        const turn = Math.atan2(q[0] - r[0], q[1] - r[1]);
        dummy.position.set(p[0], 0.02 + Math.sin(t * 1.3 + i) * 0.02, p[1]);
        dummy.rotation.set(0, turn, Math.sin(t + i) * 0.03);
        dummy.scale.setScalar(size);
        dummy.updateMatrix();
        ferryMesh.setMatrixAt(i, dummy.matrix);
        dummy.position.set(p[0] - Math.sin(turn) * 2.6 * size, 0.05, p[1] - Math.cos(turn) * 2.6 * size);
        dummy.rotation.set(0, turn + Math.PI, 0);
        dummy.scale.set(size, 1, 6 * size);
        dummy.updateMatrix();
        wakes.setMatrixAt(i, dummy.matrix);
      });
      const slot = { late: 0, soon: 0 };
      tasks.forEach((b, i) => {
        // while reading, a boat right in front of the camera must not block the view
        b.hidden = hideNear && Math.hypot(camera.x - b.x, camera.y, camera.z - b.z) < 22;
        const kind = b.late ? 'late' : 'soon';
        dummy.position.set(b.x, Math.sin(t * 0.9 + i * 2) * 0.05, b.z);
        dummy.rotation.set(Math.sin(t * 0.7 + i) * 0.025, b.turn, 0.05 + Math.sin(t * 0.8 + i) * 0.035);
        dummy.scale.setScalar(b.hidden ? 0 : 1.25);
        dummy.updateMatrix();
        taskMeshes[kind].setMatrixAt(slot[kind]++, dummy.matrix);
        dummy.position.set(b.x - Math.sin(b.turn) * 2.9, 0.05, b.z - Math.cos(b.turn) * 2.9);
        dummy.rotation.set(0, b.turn + Math.PI, 0);
        const w = b.late || b.hidden ? 0 : 1;                                  // a moored boat leaves no wake
        dummy.scale.set(1.3 * w, 1, 4.5 * w);
        dummy.updateMatrix();
        wakes.setMatrixAt(ferries.length + i, dummy.matrix);
      });
      for (const m of [ferryMesh, wakes, taskMeshes.late, taskMeshes.soon]) if (m) m.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      for (const r of routes) r.mesh.geometry.dispose();
      for (const m of [ferryMesh, wakes, taskMeshes.late, taskMeshes.soon]) drop(m);
      lights?.geometry.dispose();
      links?.geometry.dispose();
      for (const g of [...Object.values(models), wakeGeometry]) g.dispose();
      for (const m of [boat, routeMaterial, wakeMaterial, lightMaterial, linkMaterial]) m.dispose();
    },
  };
}
