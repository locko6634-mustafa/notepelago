// Islands: terrain, houses, plants, piers. Each island is its own part: simplified by distance,
// skipped when out of view, and rebuilt alone when its notes change.
import * as T from '../../../vendor/three.js';
import { HOUSE_STRIDE, PLANTS, PLANT_STRIDE, ease, staleness } from '../world.js';
import { houseModels, pierModel, plantModels } from '../models.js';

const GROUND_FAR = 70;      // thresholds for the distance from the camera to the shore
const HOUSE_FAR = 52;
const PLANT_FAR = 72;
const PLANT_NEAR = 26;      // per plant: closer than this is drawn in detail
const PLANT_NEAR_CAP = 200; // most per kind
const GROW_S = 0.7;

const dummy = new T.Object3D();

/** Geometry that shares vertex data but has its own instance attributes. */
function shareGeometry(base, extra = {}) {
  const g = new T.BufferGeometry();
  for (const [k, v] of Object.entries({ ...base.attributes, ...extra })) g.setAttribute(k, v);
  return g;
}
/** Releases only this geometry, not the shared attributes. */
function dropGeometry(g, base) {
  for (const k of Object.keys(base.attributes)) g.deleteAttribute(k);
  g.dispose();
}

function groundMaterial(island, noise) {
  const size = Math.sqrt(island.mask.length);
  const paths = new T.DataTexture(island.mask, size, size, T.RedFormat);
  paths.minFilter = T.LinearMipmapLinearFilter;
  paths.magFilter = T.LinearFilter;
  paths.generateMipmaps = true;
  paths.anisotropy = 8;
  paths.needsUpdate = true;
  const material = new T.MeshLambertMaterial({ vertexColors: true });
  material.userData.paths = paths;
  material.userData.origin = new T.Vector3(island.x0, island.z0, island.size);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { Y: { value: material.userData.paths }, N: { value: noise }, o: { value: material.userData.origin } });
    shader.vertexShader = `varying vec3 dW;\n${shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ndW = position;')}`;
    shader.fragmentShader = `varying vec3 dW;\nuniform sampler2D Y, N;\nuniform vec3 o;\n${shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        // steep slopes sample the texture from the side, flat ground from above; paths come from the mask
        vec3 face = normalize(cross(dFdx(dW), dFdy(dW)));
        float steep = smoothstep(.86, .55, abs(face.y));
        vec2 side = abs(face.x) > abs(face.z) ? dW.zy : dW.xy;
        vec3 k1 = mix(texture2D(N, dW.xz * .16).rgb, texture2D(N, side * vec2(.07, .30)).rgb, steep);
        vec3 k2 = mix(texture2D(N, dW.xz * .62).rgb, texture2D(N, side * vec2(.30, .85) + k1.r * .12).rgb, steep);
        vec3 k3 = texture2D(N, dW.xz * 2.3).rgb;
        float closeUp = smoothstep(60., 18., length(vViewPosition));
        float path = texture2D(Y, (dW.xz - o.xy) / o.z).r;
        diffuseColor.rgb *= .56 + .46 * k1.r + .44 * k2.r + (k3.r - .5) * .34 * closeUp;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.66, .55, .36) * (.75 + .5 * k2.r), path * .82);`)
      .replace('#include <normal_fragment_maps>', `
        normal = normalize(normal - (viewMatrix * vec4((k1.g - .5) * .9 + (k2.g - .5) * 1.1 + (k3.g - .5) * .5 * closeUp, 0.,
          (k1.b - .5) * .9 + (k2.b - .5) * 1.1 + (k3.b - .5) * .5 * closeUp, 0.)).xyz * (1. - path * .7));`)}`;
  };
  return material;
}

function houseMaterial() {
  const material = new T.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `attribute float glow, fresh;\nvarying float vGlow, vFresh;\nvarying vec3 vAt;\n${
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow; vFresh = fresh; vAt = position;')}`;
    shader.fragmentShader = `varying float vGlow, vFresh;\nvarying vec3 vAt;\n${shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        // a forgotten house fades and gathers moss
        float grey = dot(diffuseColor.rgb, vec3(.33));
        vec3 old = mix(vec3(grey), vec3(.34, .36, .27), .4) * (.8 + .18 * sin(vAt.y * 21. + vAt.x * 9.) * sin(vAt.z * 17. + vAt.y * 5.));
        diffuseColor.rgb = mix(old, diffuseColor.rgb, vFresh);`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vGlow * smoothstep(.45, .95, vFresh) * vec3(2.6, 1.35, .42);')}`;
  };
  return material;
}

function plantMaterial(noise) {
  const material = new T.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.N = { value: noise };
    shader.vertexShader = `varying vec3 dW;\n${shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ndW = (instanceMatrix * vec4(position, 1.)).xyz;')}`;
    shader.fragmentShader = `varying vec3 dW;\nuniform sampler2D N;\n${shader.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\ndiffuseColor.rgb *= .45 + 1.1 * texture2D(N, (dW.xz + dW.yx * .7) * .75).r;')}`;
  };
  return material;
}

export function createIslands({ scene, noise, reduced }) {
  const houses = houseModels();
  const plants = plantModels();
  const materials = { house: houseMaterial(), plant: plantMaterial(noise), pier: new T.MeshLambertMaterial({ vertexColors: true }) };
  const tones = Object.fromEntries(PLANTS.map((k) => [k, plants[k].tones.map((c) => new T.Color(c))]));
  const live = new Map();
  let detail = true;
  let reach = 1;              // detail range factor, shortened when the graphics card cannot keep up
  const at = new T.Vector3(1e9, 0, 0);

  const add = (island, mesh, cast = true) => {
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    mesh.boundingSphere = island.sphere;
    island.group.add(mesh);
    return mesh;
  };

  function buildPlants(island) {
    island.plantSets = PLANTS.map((kind, type) => {
      const src = island.data.plants[type];
      const n = src.length / PLANT_STRIDE;
      if (!n) return null;
      const model = plants[kind];
      const matrix = new T.InstancedBufferAttribute(new Float32Array(n * 16), 16);
      const color = new T.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      const c = new T.Color();
      for (let i = 0; i < n; i += 1) {
        const [x, y, z, turn, sx, sy, sz, tone] = src.subarray(i * PLANT_STRIDE, (i + 1) * PLANT_STRIDE);
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, turn, 0);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        dummy.matrix.toArray(matrix.array, i * 16);
        const pick = tone * tones[kind].length;
        c.copy(tones[kind][pick | 0]).multiplyScalar(0.85 + (pick % 1) * 0.35).toArray(color.array, i * 3);
      }
      const make = (base, m = matrix, col = color, count = n) => {
        const mesh = new T.InstancedMesh(shareGeometry(base), materials.plant, 0);
        mesh.instanceMatrix = m;
        mesh.instanceColor = col;
        mesh.count = count;
        mesh.userData.base = base;
        mesh.visible = false;
        return add(island, mesh);
      };
      return { n, matrix, color, model, make, far: make(model.far), mid: make(model.mid), split: null };
    }).filter(Boolean);
  }

  /** Nearby plants in detail, the rest at medium level: fills two instance lists. */
  function splitPlants(island, camera) {
    for (const s of island.plantSets) {
      if (!s.split) {
        const pool = (n) => [new T.InstancedBufferAttribute(new Float32Array(n * 16), 16).setUsage(T.DynamicDrawUsage),
          new T.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(T.DynamicDrawUsage)];
        const cap = Math.min(s.n, PLANT_NEAR_CAP);
        s.split = { near: s.make(s.model.near, ...pool(cap), 0), rest: s.make(s.model.mid, ...pool(s.n), 0), cap };
      }
      const m = s.matrix.array;
      const dist = new Float32Array(s.n);
      for (let i = 0; i < s.n; i += 1) dist[i] = Math.hypot(m[i * 16 + 12] - camera.x, m[i * 16 + 13] - camera.y, m[i * 16 + 14] - camera.z);
      let limit = PLANT_NEAR * reach;
      const close = dist.filter((d) => d < limit);
      if (close.length > s.split.cap) limit = close.sort()[s.split.cap];
      const { near, rest } = s.split;
      near.count = 0;
      rest.count = 0;
      for (let i = 0; i < s.n; i += 1) {
        const to = dist[i] < limit ? near : rest;
        to.instanceMatrix.array.set(m.subarray(i * 16, i * 16 + 16), to.count * 16);
        to.instanceColor.array.set(s.color.array.subarray(i * 3, i * 3 + 3), to.count * 3);
        to.count += 1;
      }
      for (const mesh of [near, rest]) {
        for (const [attr, size] of [[mesh.instanceMatrix, 16], [mesh.instanceColor, 3]]) {
          attr.clearUpdateRanges();
          attr.addUpdateRange(0, mesh.count * size);
          attr.needsUpdate = true;
        }
      }
    }
  }
  function dropMesh(island, mesh) {
    island.group.remove(mesh);
    dropGeometry(mesh.geometry, mesh.userData.base);
    mesh.dispose();
  }
  function dropSplit(island) {
    for (const s of island.plantSets) {
      if (!s.split) continue;
      dropMesh(island, s.split.near);
      dropMesh(island, s.split.rest);
      s.split = null;
    }
  }

  function dropHouses(island) {
    for (const set of island.houseSets) {
      dropMesh(island, set.near);
      dropMesh(island, set.far);
    }
    island.houseSets = [];
  }
  function writeHouse(set, slot, h, scale) {
    dummy.position.set(h.x, h.y, h.z);
    dummy.rotation.set(0, h.turn, 0);
    dummy.scale.setScalar(Math.max(0.001, h.scale * scale));
    dummy.updateMatrix();
    dummy.matrix.toArray(set.matrix.array, slot * 16);
    set.matrix.needsUpdate = true;
  }
  /** Houses: laid out again when a tier (number of links) changes, only recoloured when freshness changes. */
  function setHouses(island, notes, main) {
    const list = island.data.noteIds.map((id, i) => {
      const note = notes.get(id);
      const isMain = id === main;
      const tier = isMain && island.data.noteIds.length > 2 ? 3 : note.tier;
      const [x, y, z, turn] = island.data.houses.subarray(i * HOUSE_STRIDE, (i + 1) * HOUSE_STRIDE);
      const age = note.age ?? island.middle;
      return { id, note, x, y, z, turn, tier, isMain, scale: isMain && tier === 3 ? 1.12 : 0.98, height: houses[tier].height, fresh: 1 - ease(0.12, 0.72, staleness(age)), age, island };
    });
    const sign = list.map((h) => h.tier).join();
    if (sign !== island.houseSign) {
      dropHouses(island);
      island.houseSign = sign;
      island.houseSets = houses.map((model, tier) => {
        const mine = list.filter((h) => h.tier === tier);
        if (!mine.length) return null;
        const matrix = new T.InstancedBufferAttribute(new Float32Array(mine.length * 16), 16);
        const fresh = new T.InstancedBufferAttribute(new Float32Array(mine.length), 1);
        const make = (base) => {
          const mesh = new T.InstancedMesh(shareGeometry(base, { fresh }), materials.house, 0);
          mesh.instanceMatrix = matrix;
          mesh.count = mine.length;
          mesh.userData.base = base;
          return add(island, mesh);
        };
        return { tier, matrix, fresh, near: make(model.near), far: make(model.far) };
      }).filter(Boolean);
      island.level = null;
    }
    for (const set of island.houseSets) {
      list.filter((h) => h.tier === set.tier).forEach((h, slot) => {
        h.set = set;
        h.slot = slot;
        writeHouse(set, slot, h, 1);
        set.fresh.array[slot] = h.fresh;
      });
      set.fresh.needsUpdate = true;
    }
    island.houses = list;
  }

  function remove(key) {
    const island = live.get(key);
    if (!island) return;
    live.delete(key);
    dropHouses(island);
    dropSplit(island);
    for (const s of island.plantSets) {
      dropMesh(island, s.far);
      dropMesh(island, s.mid);
    }
    island.ground.geometry.dispose();
    island.ground.material.userData.paths.dispose();
    island.ground.material.dispose();
    island.pier.geometry.dispose();
    scene.remove(island.group);
  }

  const growing = [];
  return {
    live,
    /** Puts island data from the worker into the scene, replacing the old island if there is one. */
    put(data, notes, main, middle) {
      const before = live.get(data.key);
      const known = before && new Set(before.data.noteIds);
      remove(data.key);
      const island = {
        ...data, data, middle, group: new T.Group(), houseSets: [], houseSign: null, houses: [], plantSets: [], level: null,
        sphere: new T.Sphere(new T.Vector3(data.x, data.top / 2, data.z), data.size * 0.72 + data.top),
      };
      const { position, normal, color, near, far } = data.ground;
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(position, 3));
      g.setAttribute('normal', new T.BufferAttribute(normal, 3, true));
      g.setAttribute('color', new T.BufferAttribute(color, 3, true));
      const index = new near.constructor(near.length + far.length);
      index.set(near);
      index.set(far, near.length);
      g.setIndex(new T.BufferAttribute(index, 1));
      g.boundingSphere = island.sphere;
      island.ranges = { near: [0, near.length], far: [near.length, far.length] };
      island.ground = add(island, new T.Mesh(g, groundMaterial(data, noise)));
      const p = data.pier;
      island.pier = add(island, new T.Mesh(pierModel(p.length), materials.pier));
      island.pier.position.set(p.x, 0, p.z);
      island.pier.rotation.y = Math.atan2(p.c, p.d);
      island.pierData = p;
      buildPlants(island);
      setHouses(island, notes, main);
      live.set(data.key, island);
      scene.add(island.group);
      if (known && !reduced) for (const h of island.houses) if (!known.has(h.id)) growing.push({ h, t: 0 });
      at.x = 1e9;
      return island;
    },
    remove,
    /** Used to upload islands one by one, so the first frame does not stall on all of them. */
    groupOf: (key) => live.get(key).group,
    refresh(key, notes, main, middle) {
      const island = live.get(key);
      island.middle = middle;
      setHouses(island, notes, main);
    },
    /** New houses rise from the ground. Returns true while any is rising. */
    grow(dt) {
      for (let i = growing.length - 1; i >= 0; i -= 1) {
        const g = growing[i];
        g.t = Math.min(1, g.t + dt / GROW_S);
        const s = 1 - (1 - g.t) ** 3 * Math.cos(g.t * 5);
        if (live.get(g.h.island.key) === g.h.island) writeHouse(g.h.set, g.h.slot, g.h, s);
        if (g.t === 1) growing.splice(i, 1);
      }
      return growing.length > 0;
    },
    /** Picks the level of detail by distance; returns true if anything changed (shadows need a refresh). */
    update(camera) {
      let changed = false;
      const moved = at.distanceTo(camera) > 1.5;
      if (moved) at.copy(camera);
      for (const island of live.values()) {
        const d = (Math.hypot(camera.x - island.x, camera.y, camera.z - island.z) - island.r) / reach;
        const plant = d > (detail ? PLANT_FAR : PLANT_NEAR) ? 'far' : detail && d <= PLANT_NEAR ? 'near' : 'mid';
        const level = `${d > GROUND_FAR ? 'far' : 'near'} ${d > HOUSE_FAR ? 'far' : 'near'} ${plant}`;
        if (level !== island.level) {
          island.level = level;
          changed = true;
          const [ground, house] = level.split(' ');
          island.ground.geometry.setDrawRange(...island.ranges[ground]);
          for (const s of island.houseSets) {
            s.near.visible = house === 'near';
            s.far.visible = house === 'far';
          }
          if (plant === 'near') splitPlants(island, camera);
          else dropSplit(island);
          for (const s of island.plantSets) {
            s.far.visible = plant === 'far';
            s.mid.visible = plant === 'mid';
            if (s.split) { s.split.near.visible = true; s.split.rest.visible = true; }
          }
        } else if (plant === 'near' && moved) splitPlants(island, camera);
      }
      return changed;
    },
    setDetail(on) { detail = on; at.x = 1e9; },
    setReach(value) { reach = value; at.x = 1e9; },
    dispose() {
      for (const key of [...live.keys()]) remove(key);
      for (const m of Object.values(materials)) m.dispose();
      for (const m of [...houses, ...Object.values(plants)]) for (const g of Object.values(m)) g?.isBufferGeometry && g.dispose();
    },
  };
}
