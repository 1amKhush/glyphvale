import * as THREE from 'three';

/** Material ids written to the info buffer; they select a glyph ramp in the ASCII pass. */
export const MAT = { sky: 0, dirt: 1, grass: 2, stone: 3, bark: 4, foliage: 5, water: 6, hero: 7, fx: 8, enemy: 9, rain: 10, fall: 11, flower: 12 } as const;
export type MatId = (typeof MAT)[keyof typeof MAT];
export const MAT_COUNT = 13;

/** Uniforms shared by every world material; update `.value` once per frame. */
export const shared = {
  uTime: { value: 0 },
  uPlayer: { value: new THREE.Vector3() },
  uWind: { value: new THREE.Vector2(1, 0.35) },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  /** Integrated wind offset: noise scrolls by this, so changing wind speed never jumps the pattern. */
  uWindPhase: { value: new THREE.Vector2() },
  // Environment, driven by Environment each frame.
  uSkyZenith: { value: new THREE.Color() },
  uSkyHorizon: { value: new THREE.Color() },
  uSunColor: { value: new THREE.Color() },
  uCloudColor: { value: new THREE.Color() },
  uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
  uNight: { value: 0 },
  uRain: { value: 0 },
  uWetness: { value: 0 },
  uLightning: { value: 0 },
  /** Cave axis nodes: xyz = axis point, w = tunnel radius. Set once from world.CAVE. */
  uCave: { value: Array.from({ length: 5 }, () => new THREE.Vector4()) },
  /** Bounding sphere of the cave (xyz centre, w radius): most fragments skip the tube test. */
  uCaveBound: { value: new THREE.Vector4(0, -1e4, 0, 0) },
};

/** Uniforms, noise, cave and sky helpers shared by every patched shader (and the stroke overlay). */
export const COMMON = /* glsl */ `
uniform float uTime;
uniform vec3 uPlayer;
uniform vec2 uWind;
uniform vec3 uSunDir;
uniform vec2 uWindPhase;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uSunColor;
uniform vec3 uCloudColor;
uniform vec3 uMoonDir;
uniform float uNight;
uniform float uRain;
uniform float uWetness;
uniform float uLightning;
uniform vec4 uCave[5];
uniform vec4 uCaveBound;
varying vec3 vGvWorld;
varying vec3 vGv; // x: world-anchored variant, y: animated parameter, z: free (per material)
float gvHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float gvNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gvHash(i), gvHash(i + vec2(1, 0)), u.x), mix(gvHash(i + vec2(0, 1)), gvHash(i + vec2(1, 1)), u.x), u.y);
}
// Cave tube: x = distance outside the wall (negative inside), y = metres along the axis from the mouth.
vec2 gvCave(vec3 p) {
  vec2 best = vec2(1e9, 0.0);
  if (distance(p, uCaveBound.xyz) > uCaveBound.w) return best;
  float acc = 0.0;
  for (int i = 0; i < 4; i++) {
    vec3 a = uCave[i].xyz, ab = uCave[i + 1].xyz - a;
    float L = length(ab);
    float t = clamp(dot(p - a, ab) / max(L * L, 1e-4), 0.0, 1.0);
    float wall = length(p - a - ab * t) - mix(uCave[i].w, uCave[i + 1].w, t);
    if (wall < best.x) best = vec2(wall, acc + t * L);
    acc += L;
  }
  return best;
}
// 1 in the open, falling toward 0 deep in the cave: how much sky light reaches.
float gvCaveAO(vec3 p) {
  vec2 c = gvCave(p);
  return 1.0 - (1.0 - smoothstep(0.3, 1.5, c.x)) * smoothstep(0.5, 7.0, c.y) * 0.96;
}
float gvFbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * gvNoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s / 0.9375;
}
// The sky along a direction: used by the sky dome and by every reflection (water, puddles).
struct GvSky { vec3 color; float cloud; float points; float variant; };
GvSky gvSky(vec3 dir) {
  GvSky o;
  float up = dir.y;
  float clear = 1.0 - uRain * 0.85;
  vec3 c = mix(uSkyHorizon, uSkyZenith, pow(clamp(up, 0.0, 1.0), 0.45));
  c *= mix(1.0, 0.5, smoothstep(0.0, -0.3, up));
  float sd = max(dot(dir, uSunDir), 0.0);
  c += uSunColor * (pow(sd, 8.0) * 0.6 + pow(sd, 600.0) * 8.0) * clear * smoothstep(-0.1, 0.05, uSunDir.y);
  float md = max(dot(dir, uMoonDir), 0.0);
  float moon = smoothstep(0.9993, 0.9996, md) * uNight * clear;
  c += vec3(0.8, 0.85, 1.0) * (moon * 1.5 + pow(md, 60.0) * 0.08 * uNight * clear);
  // Stars: about one per few glyph cells, twinkling.
  vec2 su = vec2(atan(dir.z, dir.x) * 0.5, asin(clamp(up, -1.0, 1.0))) * 600.0;
  float sh = gvHash(floor(su));
  float star = step(0.996, sh) * smoothstep(0.02, 0.2, up) * smoothstep(0.45, 0.85, uNight) * clear * (0.6 + 0.4 * sin(uTime * (2.0 + sh * 5.0) + sh * 40.0));
  vec2 cp = dir.xz / (max(up, 0.02) + 0.15) * 1.6 + uWindPhase * 0.02;
  float cover = mix(0.45, 0.05, uRain);
  float cloud = smoothstep(cover, cover + 0.35, gvFbm(cp)) * smoothstep(0.0, 0.12, up);
  cloud = max(cloud, uRain * 0.7 * smoothstep(0.0, 0.1, up)); // overcast sheet
  c = mix(c, uCloudColor + uSunColor * pow(sd, 4.0) * 0.5 * clear, cloud * 0.8);
  c += vec3(0.6, 0.65, 0.8) * uLightning * 2.0 * (0.5 + cloud);
  o.points = max(star, moon) * (1.0 - cloud);
  c += vec3(0.9, 0.9, 1.0) * o.points;
  o.color = c;
  o.cloud = cloud;
  o.variant = gvHash(floor(cp * 9.0));
  return o;
}
`;

export interface GvOptions {
  mat: MatId;
  defines?: Record<string, string | number>;
  uniforms?: Record<string, THREE.IUniform>;
  /** Vertex code; `gvW` (world-space vec4) and `vGv` are in scope and may be modified. */
  vertex?: string;
  /** Runs after color_fragment: may set `diffuseColor`, `gvMat`, `gvVar`, `gvAnim`. */
  albedo?: string;
  /** Runs before opaque_fragment: may modify `outgoingLight`. */
  light?: string;
  /** Prepended to the vertex shader, after Three's defines (e.g. extra attributes). */
  vertexHead?: string;
  /** Prepended to the fragment shader, after Three's defines. */
  fragmentHead?: string;
}

function inject(src: string, token: string, code: string): string {
  if (!src.includes(token)) throw new Error(`gvPatch: shader chunk ${token} not found`);
  return src.replace(token, code);
}

function glslType(value: unknown): string {
  if (value instanceof THREE.Texture) return 'sampler2D';
  if (value instanceof THREE.Vector2) return 'vec2';
  if (value instanceof THREE.Vector3 || value instanceof THREE.Color) return 'vec3';
  if (typeof value === 'number') return 'float';
  throw new Error(`gvPatch: unsupported uniform value ${String(value)}`);
}

/**
 * Patches a built-in material so it also writes a second render target:
 * gInfo = (material id, view distance, variant, animated parameter).
 * Lighting, shadows and fog stay Three's own.
 */
export function gvPatch<T extends THREE.Material>(material: T, o: GvOptions): T {
  // Identical patches share one shader program; per-material uniform values still differ.
  const key = JSON.stringify([o.mat, o.defines, Object.keys(o.uniforms ?? {}), o.vertexHead, o.vertex, o.albedo, o.light, o.fragmentHead]);
  material.defines = { ...material.defines, GV_MAT: o.mat, ...o.defines };
  const decls = Object.entries(o.uniforms ?? {}).map(([name, u]) => `uniform ${glslType(u.value)} ${name};\n`).join('');
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, o.uniforms);
    let v = (o.vertexHead ?? '') + COMMON + decls + s.vertexShader;
    v = inject(v, '#include <project_vertex>', /* glsl */ `
      vec4 gvW = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        gvW = instanceMatrix * gvW;
      #endif
      gvW = modelMatrix * gvW;
      vGv = vec3(gvHash(floor(gvW.xz * 1.7) + floor(gvW.y * 1.7) * 7.3), 0.0, 0.0);
      ${o.vertex ?? ''}
      vGvWorld = gvW.xyz;
      vec4 mvPosition = viewMatrix * gvW;
      gl_Position = projectionMatrix * mvPosition;`);
    v = inject(v, '#include <worldpos_vertex>', 'vec4 worldPosition = gvW;');
    s.vertexShader = v;

    let f = `${o.fragmentHead ?? ''}\nlayout(location = 1) out highp vec4 gInfo;\n${COMMON}${decls}${s.fragmentShader}`;
    f = inject(f, '#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      float gvMat = float(GV_MAT);
      float gvVar = vGv.x;
      float gvAnim = vGv.y;
      float gvAO = gvCaveAO(vGvWorld);
      ${o.albedo ?? ''}`);
    // Sky (hemisphere) light fades inside the cave; torches and the lantern are point lights and still reach.
    if (f.includes('#include <lights_fragment_end>')) {
      f = inject(f, '#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse *= gvAO;');
    }
    // Fog is sky-coloured; inside the cave it must darken instead of glow.
    f = inject(f, '#include <fog_fragment>', /* glsl */ `
      #include <fog_fragment>
      #ifdef USE_FOG
        gl_FragColor.rgb = max(gl_FragColor.rgb - fogColor * fogFactor * (1.0 - gvAO), 0.0);
      #endif`);
    f = inject(f, '#include <opaque_fragment>', `${o.light ?? ''}\n#include <opaque_fragment>`);
    // premultiplied_alpha_fragment ends every built-in shader we patch (mesh, line and points).
    f = inject(f, '#include <premultiplied_alpha_fragment>', /* glsl */ `
      #include <premultiplied_alpha_fragment>
      gInfo = vec4(gvMat, distance(vGvWorld, cameraPosition), gvVar, gvAnim);`);
    s.fragmentShader = f;
  };
  material.customProgramCacheKey = () => key;
  return material;
}
