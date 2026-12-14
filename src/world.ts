import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MAT, gvPatch } from './gvMaterial';
import { fbm, rng, smoothstep, vnoise } from './noise';

export const WORLD_SIZE = 140;
export const WATER_LEVEL = 0.4;
const POND = { x: 12, z: 4, r: 12 };
const SPLAT_RES = 256;

// --- Northern scarp ---------------------------------------------------------------------------
/** A 9 m rock cliff across the valley's north end: the waterfall pours over it, the cave cuts into it. */
const SCARP = { z: -24.5, height: 9 };
const scarpWarp = (x: number) => (fbm(x * 0.03, 7.7, 3, 5) - 0.5) * 10;
/** z of the cliff's mid-line at x. */
const scarpZ = (x: number) => SCARP.z - scarpWarp(x);

/** The cave mouth sits at the cliff foot at this x; the tunnel runs north into the plateau. */
const CAVE_X = -11;
const PATH: [number, number][] = [[-6, 72], [-4, 44], [0, 26], [-1, 13], [-8, -2], [-12, -14], [CAVE_X, scarpZ(CAVE_X) + 3]];

function pathDistance(x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < PATH.length - 1; i++) {
    const [ax, az] = PATH[i], [bx, bz] = PATH[i + 1];
    const dx = bx - ax, dz = bz - az;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/** Terrain before the stream channel is carved. */
function heightBase(x: number, z: number): number {
  let h = (fbm(x * 0.017 + 3.1, z * 0.017 - 1.7, 5, 11) - 0.5) * 10;
  h += (fbm(x * 0.07, z * 0.07, 3, 23) - 0.5) * 1.4;
  const u = scarpZ(x) - z; // metres north of the cliff line
  h += smoothstep(-10, 0, u) * 3; // foothills rising to the cliff
  h += smoothstep(-1, 1, u) * SCARP.height; // the cliff
  h += smoothstep(1, 20, u) * (3 + fbm(x * 0.035, z * 0.035, 4, 31) * 10); // plateau
  // Rim hills frame the valley.
  const e = Math.max(Math.abs(x), Math.abs(z)) / (WORLD_SIZE / 2);
  h += smoothstep(0.55, 1.0, e) * 14;
  h -= smoothstep(3, 0, pathDistance(x, z)) * 0.35;
  const d = Math.hypot(x - POND.x, z - POND.z) / POND.r;
  h = THREE.MathUtils.lerp(h, WATER_LEVEL - 4.2 + d * 3, smoothstep(1.3, 0.4, d));
  return h + 1.6;
}

// --- Stream: plateau → over the cliff → plunge pool → pond ---------------------------------------
const STREAM_X = 15;
const STREAM_PATH: [number, number][] = [
  [19, -50], [17, -38], [STREAM_X + 0.5, scarpZ(STREAM_X) - 3], [STREAM_X, scarpZ(STREAM_X) + 3.5], [14, -12], [13, -6.5], [12.5, -3],
];
const POOL_AT = 3; // STREAM_PATH index of the plunge pool

interface StreamSample { x: number; z: number; s: number; surface: number; halfWidth: number; steep: number }

/** Water-surface profile sampled along the stream: never rises downstream, never below the pond. */
const STREAM: StreamSample[] = (() => {
  const out: StreamSample[] = [];
  let s = 0, level = Infinity;
  const pool = STREAM_PATH[POOL_AT];
  for (let i = 0; i < STREAM_PATH.length - 1; i++) {
    const [ax, az] = STREAM_PATH[i], [bx, bz] = STREAM_PATH[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.ceil(len / 0.35);
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const t = k / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      level = Math.max(WATER_LEVEL + 0.05, Math.min(level, heightBase(x, z) - 0.35));
      const poolness = Math.exp(-((x - pool[0]) ** 2 + (z - pool[1]) ** 2) / 6);
      out.push({ x, z, s: s + len * t, surface: level, halfWidth: 1.0 + poolness * 2.4, steep: 0 });
    }
    s += len;
  }
  for (let i = 0; i < out.length; i++) {
    const a = out[Math.max(0, i - 1)], b = out[Math.min(out.length - 1, i + 1)];
    out[i].steep = smoothstep(0.9, 2.2, (a.surface - b.surface) / Math.max(1e-3, b.s - a.s));
  }
  return out;
})();

/** The bottom of the waterfall: where spray rises and the roar comes from. */
export const FALL_BASE = (() => {
  let last = 0;
  STREAM.forEach((p, i) => (p.steep > 0.5 ? (last = i) : 0));
  const p = STREAM[last];
  return { position: new THREE.Vector3(p.x, p.surface, p.z), s: p.s };
})();

const STREAM_BOX = STREAM.reduce(
  (b, p) => ({ x0: Math.min(b.x0, p.x - 6), x1: Math.max(b.x1, p.x + 6), z0: Math.min(b.z0, p.z - 6), z1: Math.max(b.z1, p.z + 6) }),
  { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity },
);
const FAR = { p: STREAM[0], d: Infinity };

/** Nearest stream sample and the distance to it (Infinity when well clear of the stream). */
function nearestStream(x: number, z: number): { p: StreamSample; d: number } {
  if (x < STREAM_BOX.x0 || x > STREAM_BOX.x1 || z < STREAM_BOX.z0 || z > STREAM_BOX.z1) return FAR;
  let best = STREAM[0], bestD = Infinity;
  for (const p of STREAM) {
    const d = (x - p.x) ** 2 + (z - p.z) ** 2;
    if (d < bestD) [best, bestD] = [p, d];
  }
  return { p: best, d: Math.sqrt(bestD) };
}

/** Distance (m) from the stream's edge; negative inside the water. */
export function streamEdgeDistance(x: number, z: number): number {
  const { p, d } = nearestStream(x, z);
  return d - p.halfWidth;
}

/** Flat apron at floor level in front of the cave mouth, so the path runs straight in. */
let apron: { x: number; z: number; floor: number } | null = null;
function caveApron(x: number, z: number, h: number): number {
  apron ??= { x: CAVE_X, z: scarpZ(CAVE_X) + 1.6, floor: heightBase(CAVE_X, scarpZ(CAVE_X) + 3) };
  const d = Math.hypot(x - apron.x, z - apron.z);
  return d > 3.6 ? h : Math.min(h, THREE.MathUtils.lerp(apron.floor, h, smoothstep(2.0, 3.6, d)));
}

export function heightAt(x: number, z: number): number {
  const h = caveApron(x, z, heightBase(x, z));
  const { p, d } = nearestStream(x, z);
  const hw = p.halfWidth;
  if (d > hw + 2.2) return h;
  const depth = 0.5 + (hw - 1) * 0.5; // deeper in the pool
  const bed = p.surface - depth * Math.max(0, 1 - (d / hw) ** 2);
  return Math.min(h, THREE.MathUtils.lerp(bed, h, smoothstep(hw * 0.8, hw + 2.2, d)));
}

// --- Cave: a tunnel from the cliff foot north into the plateau, ending in a chamber -------------
/** Axis nodes (x, y, z) with the tunnel radius at each; y is the axis height, the floor is flat. */
export const CAVE = (() => {
  const ez = scarpZ(CAVE_X);
  const floor = heightBase(CAVE_X, ez + 3);
  const axis = floor + 1.7;
  const nodes: [number, number, number][] = [
    [CAVE_X, ez + 1.0, 2.6], [CAVE_X - 0.5, ez - 5, 2.4], [CAVE_X - 2, ez - 11, 2.3], [CAVE_X - 4, ez - 17, 4.6], [CAVE_X - 5, ez - 22, 0.6],
  ];
  return { floor, nodes: nodes.map(([x, z, r]) => ({ p: new THREE.Vector3(x, axis, z), r })) };
})();

export interface CaveHit {
  /** Distance outside the tube wall (negative inside). */
  wall: number;
  /** Metres along the axis from the mouth. */
  along: number;
  /** Closest axis point and the radius there. */
  center: THREE.Vector3;
  radius: number;
}

const caveTmp = new THREE.Vector3();
/** Nearest point of the cave tube to p; pass y = null for a 2D (footprint) query. Mirrors gvCave in the shaders. */
export function caveQuery(x: number, y: number | null, z: number): CaveHit {
  const hit: CaveHit = { wall: Infinity, along: 0, center: new THREE.Vector3(), radius: 0 };
  let acc = 0;
  const n = CAVE.nodes;
  for (let i = 0; i < n.length - 1; i++) {
    const a = n[i].p, b = n[i + 1].p;
    const abx = b.x - a.x, abz = b.z - a.z, aby = y === null ? 0 : b.y - a.y;
    const L2 = abx * abx + aby * aby + abz * abz;
    const t = THREE.MathUtils.clamp(((x - a.x) * abx + ((y ?? a.y) - a.y) * aby + (z - a.z) * abz) / L2, 0, 1);
    caveTmp.set(a.x + abx * t, a.y + (b.y - a.y) * t, a.z + abz * t);
    const r = n[i].r + (n[i + 1].r - n[i].r) * t;
    const d = Math.hypot(x - caveTmp.x, y === null ? 0 : y - caveTmp.y, z - caveTmp.z);
    if (d - r < hit.wall) Object.assign(hit, { wall: d - r, along: acc + Math.sqrt(L2) * t, radius: r }), hit.center.copy(caveTmp);
    acc += Math.sqrt(L2);
  }
  return hit;
}

/** Floor height where the cave footprint is walkable, else null. */
export function caveFloorAt(x: number, z: number): number | null {
  return caveQuery(x, null, z).wall < -0.6 ? CAVE.floor : null;
}

/** 0 outside, rising to 1 deep in the cave (where sky light no longer reaches). */
export function caveDepth(p: THREE.Vector3): number {
  const h = caveQuery(p.x, p.y, p.z);
  return (1 - smoothstep(0.3, 1.5, h.wall)) * smoothstep(0.5, 7, h.along);
}

/** Ground for anything that walks: the cave floor inside the tunnel, terrain elsewhere. */
export function groundHeight(x: number, z: number): number {
  return caveFloorAt(x, z) ?? heightAt(x, z);
}

export interface Surface { h: number; grass: number; path: number; rock: number }

export function surfaceAt(x: number, z: number): Surface {
  const h = heightAt(x, z);
  const e = 0.6;
  const slope = Math.hypot(heightAt(x + e, z) - heightAt(x - e, z), heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  const rock = smoothstep(0.75, 1.05, slope + (vnoise(x * 0.3, z * 0.3, 3) - 0.5) * 0.3);
  const wobble = (vnoise(x * 0.25, z * 0.25, 9) - 0.5) * 1.6;
  const shore = smoothstep(WATER_LEVEL + 0.7, WATER_LEVEL + 0.15, h);
  const bed = smoothstep(1.2, 0.2, streamEdgeDistance(x, z));
  const path = Math.max(smoothstep(2.3, 1.2, pathDistance(x, z) + wobble), shore, bed) * (1 - rock);
  return { h, grass: Math.max(0, 1 - rock - path), path, rock };
}

/** RGBA = grass, path, rock, height around the water line (±4 m). */
function buildSplat(): THREE.DataTexture {
  const data = new Uint8Array(SPLAT_RES * SPLAT_RES * 4);
  for (let iz = 0; iz < SPLAT_RES; iz++) {
    for (let ix = 0; ix < SPLAT_RES; ix++) {
      const x = ((ix + 0.5) / SPLAT_RES - 0.5) * WORLD_SIZE;
      const z = ((iz + 0.5) / SPLAT_RES - 0.5) * WORLD_SIZE;
      const s = surfaceAt(x, z);
      const o = (iz * SPLAT_RES + ix) * 4;
      data[o] = s.grass * 255;
      data[o + 1] = s.path * 255;
      data[o + 2] = s.rock * 255;
      data[o + 3] = THREE.MathUtils.clamp((s.h - WATER_LEVEL + 4) / 8, 0, 1) * 255;
    }
  }
  const tex = new THREE.DataTexture(data, SPLAT_RES, SPLAT_RES);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const SPLAT_UV = `(vGvWorld.xz / ${WORLD_SIZE.toFixed(1)} + 0.5)`;

function makeTerrain(splat: THREE.Texture): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, 300, 300).rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const mat = gvPatch(new THREE.MeshLambertMaterial(), {
    mat: MAT.grass,
    uniforms: { tSplat: { value: splat } },
    albedo: /* glsl */ `
      vec2 cv = gvCave(vGvWorld);
      if (cv.x < -0.6 && cv.y > 0.05) discard; // the tunnel is cut out of the hill (inside the lumpy wall, past the mouth)
      vec4 sp = texture2D(tSplat, ${SPLAT_UV});
      float n = gvFbm(vGvWorld.xz * 0.35);
      vec3 cGrass = mix(vec3(0.07, 0.15, 0.03), vec3(0.16, 0.22, 0.05), n);
      vec3 cDirt = mix(vec3(0.20, 0.13, 0.07), vec3(0.32, 0.23, 0.13), n);
      float strata = gvNoise(vec2(vGvWorld.y * 2.5 + n * 2.0, vGvWorld.x * 0.15));
      vec3 cRock = mix(vec3(0.2, 0.19, 0.2), vec3(0.44, 0.39, 0.33), strata);
      diffuseColor.rgb = mix(cGrass, cDirt, smoothstep(0.4, 0.6, sp.g));
      diffuseColor.rgb = mix(diffuseColor.rgb, cRock, smoothstep(0.4, 0.6, sp.b));
      gvMat = sp.b > 0.5 ? ${MAT.stone}.0 : (sp.g > 0.5 ? ${MAT.dirt}.0 : ${MAT.grass}.0);
      gvVar = sp.b > 0.5 ? strata : gvHash(floor(vGvWorld.xz * 5.0));
      // Rain: the ground darkens when wet and puddles collect on the path.
      diffuseColor.rgb *= 1.0 - 0.3 * uWetness;
      float puddle = smoothstep(0.7, 0.78, gvNoise(vGvWorld.xz * 0.9 + 3.7)) * smoothstep(0.45, 0.7, sp.g) * smoothstep(0.2, 0.8, uWetness);
      if (puddle > 0.5) {
        gvMat = ${MAT.water}.0;
        diffuseColor.rgb = vec3(0.02, 0.03, 0.04);
        gvAnim = uRain * gvNoise(vGvWorld.xz * 6.0 + uTime * 3.0);
      }`,
    light: /* glsl */ `
      if (puddle > 0.0) {
        vec3 V = normalize(cameraPosition - vGvWorld);
        GvSky refl = gvSky(reflect(-V, vec3(0.0, 1.0, 0.0)));
        outgoingLight = mix(outgoingLight, refl.color * 0.2, puddle * 0.8);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

/** Meadow rectangle covered by grass, flowers and the cut map. */
export const MEADOW = { x0: -56, z0: -34, w: 112, d: 100 };
export const MEADOW_UV = `((gvBase.xz - vec2(${MEADOW.x0.toFixed(1)}, ${MEADOW.z0.toFixed(1)})) / vec2(${MEADOW.w.toFixed(1)}, ${MEADOW.d.toFixed(1)}))`;

/**
 * Where grass has been cut: 1 = freshly mown, fading back to 0 as it regrows.
 * The grass and flower vertex shaders read it to shorten blades.
 */
export class GrassCut {
  static readonly RES = 256;
  readonly texture: THREE.DataTexture;
  private readonly data = new Uint8Array(GrassCut.RES * GrassCut.RES);
  private regrowTimer = 0;

  constructor() {
    this.texture = new THREE.DataTexture(this.data, GrassCut.RES, GrassCut.RES, THREE.RedFormat);
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
  }

  /** Mow an arc of `radius` m in front of `at` (dir: unit XZ). Returns true if any standing grass was cut. */
  cut(at: THREE.Vector3, dir: THREE.Vector3, radius: number): boolean {
    const R = GrassCut.RES;
    const cx = ((at.x - MEADOW.x0) / MEADOW.w) * R, cz = ((at.z - MEADOW.z0) / MEADOW.d) * R;
    const rx = (radius / MEADOW.w) * R, rz = (radius / MEADOW.d) * R;
    let any = false;
    for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        if (x < 0 || z < 0 || x >= R || z >= R) continue;
        const wx = ((x + 0.5) / R) * MEADOW.w + MEADOW.x0 - at.x, wz = ((z + 0.5) / R) * MEADOW.d + MEADOW.z0 - at.z;
        const d = Math.hypot(wx, wz);
        if (d > radius || (d > 0.4 && (wx * dir.x + wz * dir.z) / d < -0.2)) continue;
        if (this.data[z * R + x] < 200) any = true;
        this.data[z * R + x] = 255;
      }
    }
    this.texture.needsUpdate = true;
    return any;
  }

  /** Regrowth: fully back in about a minute. */
  update(dt: number): void {
    this.regrowTimer += dt;
    if (this.regrowTimer < 0.5) return;
    this.regrowTimer = 0;
    let changed = false;
    for (let i = 0; i < this.data.length; i++) {
      if (this.data[i] > 0) {
        this.data[i] = Math.max(0, this.data[i] - 2);
        changed = true;
      }
    }
    if (changed) this.texture.needsUpdate = true;
  }
}

/** Vertex code shared by grass and flowers: wind gusts, the player's push, and cut-down blades. */
export const BLADE_MOTION = /* glsl */ `
  vec3 gvBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float bladeH = length(instanceMatrix[1].xyz);
  float gust = gvFbm(gvBase.xz * 0.07 - uWindPhase);
  float flutter = sin(uTime * 2.3 + gvBase.x * 0.9 + gvBase.z * 0.6) * 0.12;
  vec2 bend = uWind * (gust * gust * 1.6 + flutter);
  vec2 away = gvBase.xz - uPlayer.xz;
  float d = length(away);
  bend += away / max(d, 1e-3) * smoothstep(1.4, 0.2, d) * 1.6;
  float k = position.y * position.y;
  float standing = 1.0 - 0.82 * texture2D(tCut, ${MEADOW_UV}).r;
  gvW.xz += bend * k * bladeH * 0.8 * standing;
  gvW.y -= dot(bend, bend) * k * bladeH * 0.18 * standing;
  gvW.y = gvBase.y + (gvW.y - gvBase.y) * standing;`;

/** Blades the stroke overlay draws: x, y, z, height, seed — a fixed subset of the meadow's grass. */
const STROKE_EVERY = 1;
/** A hash of its own, so taking stroke seeds leaves the placement rng (the meadow's layout) as it was. */
const strokeSeed = (i: number): number => { const v = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return v - Math.floor(v); };

function makeGrass(count: number, cut: GrassCut, strokes: number[]): THREE.Group {
  // Tapered blade, height 1, normals straight up so lighting follows the ground, not the blade.
  const ys = [0, 0, 0.45, 0.45, 0.8, 0.8, 1];
  const ws = [0.5, -0.5, 0.38, -0.38, 0.2, -0.2, 0];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(ys.flatMap((y, i) => [ws[i], y, 0]), 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(ys.flatMap(() => [0, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6]);

  const mat = gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.13, 0.3, 0.04), side: THREE.DoubleSide }), {
    mat: MAT.grass,
    // Keep the up-facing normal on back faces too; DOUBLE_SIDED would flip it.
    fragmentHead: '#undef DOUBLE_SIDED',
    uniforms: { tCut: { value: cut.texture } },
    vertex: BLADE_MOTION + /* glsl */ `
      vGv = vec3(gvHash(gvBase.xz), gust, position.y);`,
    albedo: `diffuseColor.rgb *= mix(0.2, 1.2, vGv.z);`,
    light: `outgoingLight *= 1.0 + vGv.y * 0.45;`,
  });

  // Blades are binned into tiles, each its own instanced mesh with real bounds, so the
  // renderer frustum-culls whole tiles; one valley-wide mesh would process every blade every frame.
  const TILES = 6, X0 = MEADOW.x0, Z0 = MEADOW.z0, W = MEADOW.w, D = MEADOW.d;
  const bins: { matrices: number[]; colors: number[] }[] = Array.from({ length: TILES * TILES }, () => ({ matrices: [], colors: [] }));
  const r = rng(7);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let placed = 0;
  for (let tries = 0; placed < count && tries < count * 6; tries++) {
    const x = X0 + r() * W, z = Z0 + r() * D;
    const surf = surfaceAt(x, z);
    if (surf.h < WATER_LEVEL + 0.25 || r() > surf.grass ** 1.5) continue;
    if (streamEdgeDistance(x, z) < 0.4 || caveQuery(x, null, z).wall < 1) continue;
    // No blades on the plateau: it faces the camera across the valley, so blades there are pure overdraw,
    // and at that distance the terrain's own grass glyphs read the same.
    if (z < scarpZ(x) + 0.5) continue;
    const clump = fbm(x * 0.12, z * 0.12, 3, 41);
    const height = (0.3 + clump * 0.75) * (0.7 + r() * 0.6);
    p.set(x, surf.h - 0.03, z);
    q.setFromAxisAngle(up, r() * Math.PI);
    s.set(0.07 + r() * 0.04, height, 1);
    const tx = Math.min(TILES - 1, Math.floor(((x - X0) / W) * TILES));
    const tz = Math.min(TILES - 1, Math.floor(((z - Z0) / D) * TILES));
    const bin = bins[tz * TILES + tx];
    bin.matrices.push(...m.compose(p, q, s).elements);
    bin.colors.push(0.85 + r() * 0.3 + clump * 0.25, 0.9 + r() * 0.2, 0.8 + r() * 0.2);
    if (placed % STROKE_EVERY === 0) strokes.push(x, surf.h - 0.03, z, height, strokeSeed(placed));
    placed++;
  }
  const group = new THREE.Group();
  for (const bin of bins) {
    const n = bin.colors.length / 3;
    if (n === 0) continue;
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    mesh.instanceMatrix.array.set(bin.matrices);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(bin.colors), 3);
    mesh.computeBoundingSphere();
    mesh.boundingSphere!.radius += 1.5; // wind and the player push blade tips about a metre
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** Clusters of small bright flower heads: they read as coloured * and o sparks in the meadow. */
function makeFlowers(cut: GrassCut): THREE.InstancedMesh {
  const palette = [new THREE.Color(1.2, 1.0, 0.25), new THREE.Color(1.1, 1.1, 1.05), new THREE.Color(0.75, 0.4, 1.1), new THREE.Color(1.2, 0.35, 0.3)];
  const r = rng(31);
  const heads: { m: THREE.Matrix4; c: THREE.Color }[] = [];
  const q = new THREE.Quaternion(), s = new THREE.Vector3();
  for (let cluster = 0; cluster < 70; cluster++) {
    const cx = MEADOW.x0 + r() * MEADOW.w, cz = MEADOW.z0 + r() * MEADOW.d;
    const surf = surfaceAt(cx, cz);
    if (surf.grass < 0.7 || cz < scarpZ(cx) + 1 || streamEdgeDistance(cx, cz) < 1) continue;
    const color = palette[Math.floor(r() * palette.length)];
    for (let i = 0; i < 45; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 1.8;
      const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
      const height = 0.35 + r() * 0.3;
      s.set(1, height, 1);
      heads.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, heightAt(x, z), z), q, s), c: color });
    }
  }
  // A head on an invisible stem: geometry sits at local y = 1, scaled by the instance's height.
  // Pre-stretched in y: the instance's height scale (≈0.5) then leaves a roughly round head.
  const geo = new THREE.OctahedronGeometry(0.07, 0).scale(1, 2, 1).translate(0, 1, 0);
  const mat = gvPatch(new THREE.MeshLambertMaterial(), {
    mat: MAT.flower,
    uniforms: { tCut: { value: cut.texture } },
    vertex: BLADE_MOTION,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, heads.length);
  heads.forEach((h, i) => {
    mesh.setMatrixAt(i, h.m);
    mesh.setColorAt(i, h.c);
  });
  mesh.computeBoundingSphere();
  mesh.receiveShadow = true;
  return mesh;
}

function makeTrees(spots: [number, number][]): THREE.Group {
  const barkParts: THREE.BufferGeometry[] = [];
  const leafParts: THREE.BufferGeometry[] = [];
  spots.forEach(([x, z], i) => {
    const r = rng(100 + i);
    const base = new THREE.Vector3(x, heightAt(x, z) - 0.2, z);
    const height = 4.5 + r() * 2.5;
    const trunk = new THREE.CylinderGeometry(0.2, 0.38, height, 8, 5).translate(0, height / 2, 0);
    const tp = trunk.attributes.position;
    for (let k = 0; k < tp.count; k++) {
      const y = tp.getY(k) / height;
      tp.setX(k, tp.getX(k) + Math.sin(y * 2.2 + i) * 0.35 * y);
    }
    barkParts.push(trunk.translate(base.x, base.y, base.z));
    for (let b = 0; b < 3; b++) {
      const len = 1.4 + r() * 1.2;
      const branch = new THREE.CylinderGeometry(0.06, 0.13, len, 5).translate(0, len / 2, 0);
      branch.rotateZ(0.7 + r() * 0.5).rotateY(r() * Math.PI * 2);
      barkParts.push(branch.translate(base.x, base.y + height * (0.55 + r() * 0.3), base.z));
    }
    const blobs = 5 + Math.floor(r() * 3);
    for (let b = 0; b < blobs; b++) {
      const rad = 1.3 + r() * 0.9;
      let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(rad, 2);
      g.deleteAttribute('normal');
      g.deleteAttribute('uv');
      g = mergeVertices(g);
      const gp = g.attributes.position;
      for (let k = 0; k < gp.count; k++) {
        const v = new THREE.Vector3().fromBufferAttribute(gp, k);
        const n = vnoise(v.x * 1.3 + b * 5, v.y * 1.3 + v.z * 0.7, 200 + i);
        v.multiplyScalar(0.8 + n * 0.45);
        gp.setXYZ(k, v.x, v.y * 0.8, v.z);
      }
      g.computeVertexNormals();
      const a = r() * Math.PI * 2, d = b === 0 ? 0 : 1 + r() * 1.2;
      leafParts.push(g.translate(base.x + Math.cos(a) * d, base.y + height + (r() - 0.3) * 1.6, base.z + Math.sin(a) * d));
    }
  });

  const bark = new THREE.Mesh(
    mergeGeometries(barkParts),
    gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.16, 0.1, 0.06) }), { mat: MAT.bark }),
  );
  const leaves = new THREE.Mesh(
    mergeGeometries(leafParts),
    gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.08, 0.2, 0.04) }), {
      mat: MAT.foliage,
      vertex: /* glsl */ `
        float sway = sin(uTime * 1.3 + gvW.x * 0.3 + gvW.z * 0.2) + 0.5 * sin(uTime * 2.7 + gvW.y);
        gvW.xz += uWind * sway * 0.05 * max(gvW.y - 3.0, 0.0) * 0.25;
        vGv.y = gvNoise(gvW.xz * 0.5 + uTime * 0.4);`,
      // Canopy between the camera and the player is cut away (dithered edge), so a tree never walls off the view.
      albedo: /* glsl */ `
        // Finer world-anchored variant than the default: close canopies read as varied type, not runs of one letter.
        gvVar = gvHash(floor(vGvWorld.xz * 4.0) + floor(vGvWorld.y * 4.0) * 7.1);
        diffuseColor.rgb *= mix(0.75, 1.35, gvVar);
        // Each tree its own hue: some deep green, some cold blue-grey under the moon, like ink on dark paper.
        float gvTree = gvHash(floor(vGvWorld.xz / 7.0) + 3.7);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.11, 0.14) * mix(0.8, 1.4, gvVar), smoothstep(0.35, 0.85, gvTree) * 0.85);
        vec3 gvToP = uPlayer + vec3(0.0, 1.0, 0.0) - cameraPosition;
        vec3 gvRel = vGvWorld - cameraPosition;
        float gvT = dot(gvRel, gvToP) / dot(gvToP, gvToP);
        if (gvT > 0.0 && gvT < 0.92 && length(gvRel - gvToP * gvT) < 2.4 + 0.8 * gvHash(gl_FragCoord.xy)) discard;`,
    }),
  );
  for (const mesh of [bark, leaves]) mesh.castShadow = mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.add(bark, leaves);
  return group;
}

function makeRocks(spots: [number, number, number][]): THREE.Mesh {
  const parts = spots.map(([x, z, size], i) => {
    const r = rng(500 + i);
    let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 2);
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    g = mergeVertices(g);
    const gp = g.attributes.position;
    for (let k = 0; k < gp.count; k++) {
      const v = new THREE.Vector3().fromBufferAttribute(gp, k);
      v.multiplyScalar(0.75 + vnoise(v.x * 1.8 + i, v.y * 1.8 + v.z, 300 + i) * 0.5);
      gp.setXYZ(k, v.x * 1.3, v.y * 0.75, v.z);
    }
    g = g.toNonIndexed(); // faceted: each face gets its own normal, so its own glyph
    g.computeVertexNormals();
    g.scale(size, size, size).rotateY(r() * Math.PI * 2);
    return g.translate(x, heightAt(x, z) + size * 0.15, z);
  });
  const mesh = new THREE.Mesh(
    mergeGeometries(parts),
    gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.3, 0.29, 0.27) }), {
      mat: MAT.stone,
      vertex: `vGv.z = normalize(mat3(modelMatrix) * objectNormal).y;`,
      albedo: /* glsl */ `
        float moss = smoothstep(0.55, 0.85, vGv.z + (gvNoise(vGvWorld.xz * 2.0) - 0.5) * 0.4);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.1, 0.19, 0.04), moss);
        if (moss > 0.5) gvMat = ${MAT.grass}.0;`,
    }),
  );
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

function makeWater(splat: THREE.Texture): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(POND.r * 3, POND.r * 3).rotateX(-Math.PI / 2).translate(POND.x, WATER_LEVEL, POND.z);
  const mat = gvPatch(new THREE.MeshLambertMaterial(), {
    mat: MAT.water,
    uniforms: { tSplat: { value: splat } },
    albedo: /* glsl */ `
      if (length(vGvWorld.xz - vec2(${POND.x.toFixed(1)}, ${POND.z.toFixed(1)})) > ${(POND.r * 1.3).toFixed(1)}) discard; // pond only
      float depth = 4.0 - texture2D(tSplat, ${SPLAT_UV}).a * 8.0;
      vec2 wp = vGvWorld.xz;
      float w1 = gvNoise(wp * 0.55 + vec2(uTime * 0.35, uTime * 0.12));
      float w2 = gvNoise(wp * 1.3 - vec2(uTime * 0.2, -uTime * 0.31));
      // Foam only at the waterline itself: gentle shelves would otherwise foam for metres.
      float foam = smoothstep(0.06, 0.0, depth) * (0.55 + 0.45 * sin(depth * 60.0 - uTime * 2.2));
      diffuseColor.rgb = mix(vec3(0.06, 0.2, 0.19), vec3(0.01, 0.04, 0.09), smoothstep(0.0, 2.5, depth));
      float drops = uRain * smoothstep(0.55, 0.9, gvNoise(wp * 5.0 + uTime * 4.0));
      gvAnim = clamp((w1 * 0.6 + w2 * 0.4) * 0.85 + foam + drops * 0.6, 0.0, 1.0);`,
    light: /* glsl */ `
      vec3 V = normalize(cameraPosition - vGvWorld);
      vec3 N = normalize(vec3((w1 - 0.5) * 0.35, 1.0, (w2 - 0.5) * 0.35));
      // Mirror the real sky (clouds, sunset, stars) along the rippled normal, with Schlick fresnel.
      GvSky refl = gvSky(reflect(-V, N));
      float schlick = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
      outgoingLight = mix(outgoingLight, refl.color * 0.8, clamp(schlick * 1.4, 0.0, 0.85));
      float sunUp = smoothstep(-0.05, 0.1, uSunDir.y) * (1.0 - uRain);
      outgoingLight += uSunColor * pow(max(dot(reflect(-uSunDir, N), V), 0.0), 80.0) * 3.0 * sunUp;
      outgoingLight += uSkyHorizon * drops * 0.4;
      outgoingLight += mix(uSkyHorizon, vec3(0.6), 0.5) * 0.6 * foam; // foam is lit by the sky, not self-lit`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * The stream as one ribbon following the water-surface profile. Where the profile is steep it is
 * the waterfall (falling streak glyphs); elsewhere it is flowing water (ripples drifting downstream).
 */
function makeRiver(): THREE.Mesh {
  const pos: number[] = [], river: number[] = [], index: number[] = [];
  STREAM.forEach((p, i) => {
    const a = STREAM[Math.max(0, i - 1)], b = STREAM[Math.min(STREAM.length - 1, i + 1)];
    const tx = b.x - a.x, tz = b.z - a.z, tl = Math.hypot(tx, tz) || 1;
    const nx = -tz / tl, nz = tx / tl;
    const w = p.halfWidth * 0.95;
    // Where it falls, push the sheet downstream (out into the air) so it never sinks into the cliff.
    const out = p.steep * 0.35;
    for (const side of [-1, 1]) {
      pos.push(p.x + nx * w * side + (tx / tl) * out, p.surface + 0.03, p.z + nz * w * side + (tz / tl) * out);
      river.push(p.s, side * 0.5 + 0.5, p.steep);
    }
    if (i > 0) {
      const o = i * 2;
      index.push(o - 2, o - 1, o, o - 1, o + 1, o);
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aRiver', new THREE.Float32BufferAttribute(river, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  const mat = gvPatch(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), {
    mat: MAT.water,
    uniforms: { uFallEnd: { value: FALL_BASE.s } },
    vertexHead: 'attribute vec3 aRiver;\n',
    vertex: `vGv = vec3(aRiver.y, aRiver.x, aRiver.z);`, // across, distance downstream, steepness
    albedo: /* glsl */ `
      float across = vGv.x, s = vGv.y, steep = vGv.z;
      // Ripples drift downstream; on the fall they become long vertical streaks moving fast.
      float flow = gvNoise(vec2(across * 4.0, s * 1.3 - uTime * 2.2)) * 0.6 + gvNoise(vec2(across * 9.0 + 3.0, s * 2.7 - uTime * 3.1)) * 0.4;
      float streak = gvNoise(vec2(across * 14.0, s * 0.5 - uTime * 7.0));
      float foam = exp(-max(s - uFallEnd, 0.0) * 0.5) * step(uFallEnd - 0.5, s) * (0.6 + 0.4 * gvNoise(vec2(across * 6.0, s * 2.0 - uTime * 4.0)));
      float edge = smoothstep(0.35, 0.5, abs(across - 0.5));
      diffuseColor.rgb = mix(vec3(0.05, 0.19, 0.2), vec3(0.75, 0.82, 0.85), max(steep * (0.45 + 0.4 * streak), foam * 0.8));
      gvMat = steep > 0.5 ? ${MAT.fall}.0 : ${MAT.water}.0;
      gvAnim = steep > 0.5 ? streak : clamp(flow * 0.8 + foam + edge * 0.3 + uRain * 0.3 * gvNoise(vGvWorld.xz * 5.0 + uTime * 4.0), 0.0, 1.0);
      gvVar = across;`,
    light: /* glsl */ `
      vec3 V = normalize(cameraPosition - vGvWorld);
      vec3 Nr = normalize(vec3((flow - 0.5) * 0.3, 1.0, (streak - 0.5) * 0.2));
      GvSky refl = gvSky(reflect(-V, Nr));
      float schlick = 0.02 + 0.98 * pow(1.0 - max(dot(Nr, V), 0.0), 5.0);
      outgoingLight = mix(outgoingLight, refl.color * 0.8, clamp(schlick * 1.4, 0.0, 0.85) * (1.0 - steep));
      outgoingLight += mix(uSkyHorizon, vec3(0.6), 0.5) * 0.5 * max(foam, steep * 0.4);`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

function makeSky(): THREE.Mesh {
  const mat = gvPatch(new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false, depthWrite: false }), {
    mat: MAT.sky,
    albedo: /* glsl */ `
      GvSky sky = gvSky(normalize(vGvWorld - cameraPosition));
      diffuseColor.rgb = sky.color;
      gvAnim = sky.cloud * (1.0 - uRain * 0.6);
      gvVar = sky.variant;
      if (sky.points > 0.05) gvMat = ${MAT.fx}.0; // stars and moon draw as bright points`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), mat);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

/** Solid circle on the ground plane. */
export interface Collider { x: number; z: number; r: number }

export interface World {
  scene: THREE.Scene;
  sky: THREE.Mesh;
  /** Sun by day, moon by night: Environment moves and recolours it. */
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  fog: THREE.Fog;
  grassCut: GrassCut;
  colliders: Collider[];
  /** Blades for the stroke overlay: 5 floats each (x, y, z, height, seed). */
  strokeBlades: Float32Array;
}

export function buildWorld(grassCount: number): World {
  const scene = new THREE.Scene();
  const fog = new THREE.Fog(new THREE.Color(0.22, 0.16, 0.17), 35, 140);
  scene.fog = fog;
  const splat = buildSplat();

  const sky = makeSky();
  const grassCut = new GrassCut();
  const strokes: number[] = [];
  scene.add(sky, makeTerrain(splat), makeGrass(grassCount, grassCut, strokes), makeFlowers(grassCut), makeWater(splat), makeRiver());
  const trees: [number, number][] = [[-14, 20], [-19, 6], [6, 30], [24, 16], [-24, -10], [30, -4], [-3, -14], [18, -16], [-30, 34]];
  scene.add(makeTrees(trees));

  const r = rng(77);
  const ez = scarpZ(CAVE_X);
  const rocks: [number, number, number][] = [
    [3, 12, 1.4], [-4, 22, 0.8], [20, 9, 1.8], [8, -6, 1.1], [-2, -20, 2.2], [24, -19, 2.4],
    // Boulders framing the cave mouth.
    [CAVE_X - 3.6, ez + 1.2, 1.5], [CAVE_X + 3.8, ez + 1.4, 1.3],
  ];
  for (let i = 0; i < 26; i++) {
    const x = (r() - 0.5) * 100, z = -30 + r() * 90;
    if (heightAt(x, z) > WATER_LEVEL + 0.3 && streamEdgeDistance(x, z) > 2 && caveQuery(x, null, z).wall > 2) rocks.push([x, z, 0.4 + r() ** 2 * 1.6]);
  }
  scene.add(makeRocks(rocks));
  const colliders: Collider[] = [
    ...trees.map(([x, z]) => ({ x, z, r: 0.45 })),
    ...rocks.map(([x, z, size]) => ({ x, z, r: size * 1.15 })),
  ];

  const hemi = new THREE.HemisphereLight(new THREE.Color(0.32, 0.38, 0.62), new THREE.Color(0.12, 0.08, 0.04), 1.2);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(new THREE.Color(1.0, 0.72, 0.45), 3.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -35, right: 35, top: 35, bottom: -35, near: 1, far: 160 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.05;
  scene.add(sun, sun.target);
  return { scene, sky, sun, hemi, fog, grassCut, colliders, strokeBlades: new Float32Array(strokes) };
}
