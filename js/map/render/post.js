// Final pass: volumetric fog at half resolution, distance haze, tone mapping (three.js), slightly richer colour.
import * as T from '../../../vendor/three.js';

const ROUGH = 48;             // coarse map of where fog can be (cells per side)
const BEND = 0.054 * 283;     // farthest the noise can push the edge of the fog (world units)

/** Widened coarse fog map: a zero cell can hold no fog, so nothing is computed there. */
function roughFog({ data, size }, B) {
  const reach = Math.ceil((BEND / B) * ROUGH) + 1;
  const hit = new Uint8Array(ROUGH * ROUGH);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    if (data[y * size + x] > 2) hit[Math.floor((y * ROUGH) / size) * ROUGH + Math.floor((x * ROUGH) / size)] = 1;
  }
  const out = new Uint8Array(ROUGH * ROUGH);
  for (let y = 0; y < ROUGH; y += 1) for (let x = 0; x < ROUGH; x += 1) {
    if (!hit[y * ROUGH + x]) continue;
    for (let j = Math.max(0, y - reach); j <= Math.min(ROUGH - 1, y + reach); j += 1) {
      out.fill(255, j * ROUGH + Math.max(0, x - reach), j * ROUGH + Math.min(ROUGH, x + reach + 1));
    }
  }
  return new T.DataTexture(out, ROUGH, ROUGH, T.RedFormat);
}

const VERTEX = 'varying vec2 u; void main() { u = uv; gl_Position = vec4(position.xy, 0., 1.); }';

export function createPost({ renderer, time, noise, sun }) {
  // 11-11-10 bit colour: keeps the brightness range at half the bandwidth
  const main = new T.WebGLRenderTarget(4, 4, { type: T.UnsignedInt101111Type, format: T.RGBFormat, samples: 4 });
  main.depthTexture = new T.DepthTexture(4, 4, T.UnsignedIntType);
  const mist = new T.WebGLRenderTarget(4, 4, { type: T.HalfFloatType, depthBuffer: false, minFilter: T.NearestFilter, magFilter: T.NearestFilter });
  const tiny = new T.WebGLRenderTarget(8, 8, { type: T.HalfFloatType, samples: 4 });
  const uniforms = {
    A: { value: main.texture }, D: { value: main.depthTexture }, F: { value: mist.texture }, S: { value: null }, R: { value: null }, N: { value: noise },
    t: time, B: { value: 280 }, back: { value: new T.Matrix4() }, K: { value: new T.Vector3() }, G: { value: sun },
    clear: { value: new T.Vector4(0, 0, 16, 0) }, haze: { value: new T.Vector2(95, 150) }, hasMist: { value: 0 }, lens: { value: new T.Vector2() },
  };
  const shared = `
    varying vec2 u;
    uniform sampler2D A, D, F, S, R, N;
    uniform float t, B, hasMist;
    uniform mat4 back;
    uniform vec3 K, G;
    uniform vec4 clear;
    uniform vec2 haze, lens;
    vec3 worldAt(vec2 at) {
      vec4 q = back * vec4(vec3(at, texture2D(D, at).r) * 2. - 1., 1.);
      return q.xyz / q.w;
    }
    // distance along the view direction from the depth texture, without a matrix product
    float ahead(vec2 at) { return lens.x / (lens.y - texture2D(D, at).r); }
    float dither() { return texelFetch(N, ivec2(gl_FragCoord.xy) & 255, 0).a; }
    float toSun(vec3 d) { return pow(max(dot(d, normalize(G * vec3(1, .2, 1))), 0.), 3.); }`;
  const mistMaterial = new T.ShaderMaterial({
    depthTest: false, depthWrite: false, uniforms, vertexShader: VERTEX,
    fragmentShader: `${shared}
      void main() {
        vec3 d = worldAt(u) - K;
        float L = length(d);
        d /= L;
        float glow = toSun(d);
        const float TOP = 9.;
        float from = K.y < TOP ? 0. : max(0., (TOP - K.y) / min(d.y, -.0001));
        float to = min(L, 1400.);
        float through = 1.;
        vec3 sum = vec3(0.);
        if (to > from) {
          float len = (to - from) / 20.;
          float j = dither();
          for (int i = 0; i < 20; i++) {
            vec3 p = K + d * (from + len * (float(i) + j));
            vec2 s = p.xz / B + .5;
            if (s.x < 0. || s.y < 0. || s.x > 1. || s.y > 1. || texture2D(R, s).r < .5) continue;
            // noise bends the edge of the fog so it does not look like a plain circle
            vec2 e1 = vec2(texture2D(N, p.xz * .012 + p.y * vec2(.011, -.007) + t * .0007).r, texture2D(N, p.zx * .013 + p.y * vec2(-.009, .012) + .37).r);
            float e2 = texture2D(N, p.xz * .034 + p.y * vec2(.031, .023) - t * .0011).r;
            s += ((e1 - .5) * .085 + (e2 - .5) * vec2(.022, -.022)) * (283. / B);
            float y = texture2D(S, s).r;
            if (y < .012) continue;
            float n = texture2D(N, p.xz * .017 + vec2(t * .0016, p.y * .012)).r * .65 + texture2D(N, p.xz * .052 + vec2(-t * .003, -p.y * .03)).r * .35;
            float height = mix(1.2, 5.2, y) * (.25 + 1.6 * n);
            float dens = smoothstep(.56 - y * .62, 1.10 - y * .50, n + .10) * y * smoothstep(height, height * .3, p.y) * 1.9;
            dens *= 1. - clear.w * smoothstep(clear.z, clear.z * .45, distance(p.xz, clear.xy));
            float o = 1. - exp(-dens * len * mix(.30, .95, smoothstep(.5, .8, -d.y)));
            vec3 r = mix(vec3(.60, .71, .74), vec3(1.16, 1.06, .92), smoothstep(0., height, p.y) * .8 + glow * .3);
            sum += through * o * r;
            through *= 1. - o;
            if (through < .02) break;
          }
        }
        gl_FragColor = vec4(sum, through);
      }`,
  });
  const finalMaterial = new T.ShaderMaterial({
    depthTest: false, depthWrite: false, uniforms, vertexShader: VERTEX,
    fragmentShader: `${shared}
      void main() {
        vec3 c = texture2D(A, u).rgb;
        vec4 near = vec4(1.5, 1.5, 1.5, -1.5) / vec2(textureSize(F, 0)).xyxy;
        vec3 d = worldAt(u) - K;
        float L = length(d);
        d /= L;
        vec3 horizon = mix(vec3(.60, .74, .77), vec3(1.02, .86, .66), toSun(d) * .85 + .08);
        c = mix(c, horizon, 1. - exp(-pow(max(0., L - haze.x) / haze.y, 1.35)));
        if (hasMist > 0. && textureLod(F, u, 0.).a + min(textureLod(F, u + near.xy, 0.).a, textureLod(F, u - near.xy, 0.).a) + min(textureLod(F, u + near.zw, 0.).a, textureLod(F, u - near.zw, 0.).a) < 2.997) {
          // upscale the half resolution fog from neighbours at a similar depth
          vec2 px = 1. / vec2(textureSize(F, 0)), at = u / px - .5, k0 = (floor(at) + .5) * px, f = fract(at);
          vec4 sum = vec4(0.);
          float total = 0., Z = ahead(u);
          for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
            vec2 q = k0 + vec2(i, j) * px, w = mix(1. - f, f, vec2(i, j));
            float g = (w.x * w.y + .002) / (1. + abs(ahead(q) - Z) * 1.5);
            sum += texture2D(F, q) * g;
            total += g;
          }
          sum /= total;
          c = c * sum.a + sum.rgb;
        }
        gl_FragColor = vec4(c, 1.);
        #include <tonemapping_fragment>
        gl_FragColor.rgb = max(vec3(0.), mix(vec3(dot(gl_FragColor.rgb, vec3(.3, .55, .15))), gl_FragColor.rgb, 1.16));
        #include <colorspace_fragment>
        gl_FragColor.rgb += (dither() - .5) / 255.;
      }`,
  });
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), finalMaterial);
  quad.frustumCulled = false;
  const stage = new T.Scene();
  stage.add(quad);
  const eye = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return {
    uniforms,
    setSize(w, h) {
      main.setSize(w, h);
      mist.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    },
    setFog({ data, size }, B) {
      const tex = new T.DataTexture(data, size, size, T.RedFormat);
      tex.minFilter = T.LinearFilter;
      tex.magFilter = T.LinearFilter;
      tex.needsUpdate = true;
      uniforms.S.value?.dispose();
      uniforms.S.value = tex;
      uniforms.R.value?.dispose();
      uniforms.R.value = roughFog({ data, size }, B);
      uniforms.R.value.needsUpdate = true;
      uniforms.B.value = B;
      uniforms.hasMist.value = data.some((v) => v > 12) ? 1 : 0;       // without fog the pass never runs
    },
    /** Compiles the shaders in the background. */
    async compile(scene, camera) {
      renderer.setRenderTarget(main);
      const jobs = [renderer.compileAsync(scene, camera)];
      for (const [material, target] of [[mistMaterial, mist], [finalMaterial, null]]) {
        quad.material = material;
        renderer.setRenderTarget(target);
        jobs.push(renderer.compileAsync(stage, eye));
      }
      renderer.setRenderTarget(null);
      await Promise.all(jobs);
    },
    /** Uploads the textures and vertex data of one group by drawing it into a tiny target. */
    warm(group, scene, camera) {
      const others = scene.children.filter((c) => c !== group && c.visible && !c.isLight);
      for (const c of others) c.visible = false;
      renderer.setRenderTarget(tiny);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      for (const c of others) c.visible = true;
    },
    render(scene, camera) {
      renderer.setRenderTarget(main);
      renderer.render(scene, camera);
      const triangles = renderer.info.render.triangles;
      uniforms.back.value.copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
      uniforms.K.value.copy(camera.position);
      uniforms.lens.value.set((camera.near * camera.far) / (camera.far - camera.near), camera.far / (camera.far - camera.near));
      if (uniforms.hasMist.value) {
        quad.material = mistMaterial;
        renderer.setRenderTarget(mist);
        renderer.render(stage, eye);
      }
      quad.material = finalMaterial;
      renderer.setRenderTarget(null);
      renderer.render(stage, eye);
      return triangles;
    },
    dispose() {
      main.depthTexture.dispose();
      main.dispose();
      mist.dispose();
      tiny.dispose();
      uniforms.S.value?.dispose();
      uniforms.R.value?.dispose();
      quad.geometry.dispose();
      mistMaterial.dispose();
      finalMaterial.dispose();
    },
  };
}
