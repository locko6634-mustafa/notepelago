// The sea: colour by depth, wave normals, shore foam, sun path and island shadows.
import * as T from '../../../vendor/three.js';

export function createWater({ time, noise, sun }) {
  const uniforms = {
    t: time, N: { value: noise }, H: { value: null }, G: { value: sun }, B: { value: 280 },
  };
  const material = new T.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec3 w;
      void main() {
        w = (modelMatrix * vec4(position, 1.)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.);
      }`,
    fragmentShader: `
      uniform float t, B;
      uniform sampler2D H, N;
      uniform vec3 G;
      varying vec3 w;
      void main() {
        vec2 p = w.xz, u = p / B + .5;
        vec2 m = texture2D(H, u).rg;
        bool inside = all(greaterThan(u, vec2(.002))) && all(lessThan(u, vec2(.998)));
        float depth = inside ? -m.r : 9.;
        float lit = inside ? m.g : 1.;
        vec3 v = cameraPosition - w;
        float far = length(v);
        v /= far;
        // wave slope drifting at three scales; fine waves fade with distance
        vec3 a = texture2D(N, p * .021 + vec2(t * .004, t * .003)).rgb;
        vec3 b = texture2D(N, p * .067 + vec2(-t * .009, t * .006)).rgb;
        vec3 c = texture2D(N, p * .23 + vec2(t * .021, -t * .016)).rgb;
        vec2 e = (a.gb - .5) * .55 + (b.gb - .5) * .6 + (c.gb - .5) * .5 * exp(-far * .008);
        e *= mix(.35, 1., smoothstep(0., 2.5, depth));
        vec3 n = normalize(vec3(-e.x * .34, 1., -e.y * .34));
        // sea bed: sand with patches of seagrass; light fades with depth, red first
        float grass = smoothstep(.46, .60, texture2D(N, p * .034).r) * smoothstep(.5, 1.4, depth);
        vec3 bed = mix(vec3(.80, .72, .50), vec3(.10, .24, .17), grass * .8);
        vec3 body = mix(vec3(.018, .155, .185), vec3(.03, .21, .225), a.r);
        vec3 through = exp(-max(depth, 0.) * vec3(1.55, .42, .50));
        vec3 col = mix(body, bed * vec3(.62, 1., .92), through * exp(-max(depth, 0.) * .16));
        col *= mix(vec3(.42, .55, .66), vec3(1.), lit);
        // sky reflection and sun path
        float fresnel = .02 + .98 * pow(1. - max(dot(n, v), 0.), 5.);
        vec3 r = reflect(-v, n);
        vec3 sky = mix(vec3(.86, .83, .74), vec3(.33, .56, .68), smoothstep(0., .55, r.y));
        sky += vec3(.5, .26, .08) * pow(max(dot(normalize(r * vec3(1, .3, 1)), normalize(G * vec3(1, .3, 1))), 0.), 6.);
        col = mix(col, sky, clamp(fresnel * .9, 0., .85));
        float glint = max(dot(r, G), 0.);
        col += vec3(1., .80, .50) * (pow(glint, 220.) * 3.5 + pow(glint, 28.) * .16) * lit;
        // shore foam
        float k = texture2D(N, p * .11 + t * .006).r;
        float swell = sin(depth * 13. + t * .9 + k * 9.) * .5 + .5;
        float foam = smoothstep(.34, .0, depth + (k - .5) * .35) * (.45 + .55 * swell) * step(-.6, depth);
        foam += smoothstep(.10, 0., depth) * .4;
        col = mix(col, vec3(.93, .96, .92) * mix(.55, 1., lit), clamp(foam, 0., .9));
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), material);
  mesh.frustumCulled = false;
  return {
    mesh,
    setSea({ data, size }, B) {
      const tex = new T.DataTexture(data, size, size, T.RGFormat, T.HalfFloatType);
      tex.minFilter = T.LinearFilter;
      tex.magFilter = T.LinearFilter;
      tex.needsUpdate = true;
      uniforms.H.value?.dispose();
      uniforms.H.value = tex;
      uniforms.B.value = B;
    },
    dispose() {
      uniforms.H.value?.dispose();
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
