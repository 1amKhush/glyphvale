import * as THREE from 'three';
import type { AsciiOverlay, AsciiRenderer } from './ascii';
import { COMMON, MAT, shared } from './gvMaterial';
import { MEADOW_UV, type GrassCut } from './world';

/**
 * Grass as pen strokes: a fixed subset of the meadow's blades is drawn again on top of the glyphs,
 * as thin anti-aliased lines at screen resolution, so near grass reads as a field of slanted strokes
 * over black instead of one glyph per cell. Strokes are world-anchored (no swimming when the camera
 * moves), sway with the same wind and player push as the 3D blades, and take their colour from the
 * glyph grid at their root, so sunlight, the lantern, fire and night all reach them.
 * Occlusion: a stroke fragment is dropped when the scene is nearer than the blade there.
 *
 * Some blades carry a dew drop instead: a tiny twinkling star or ring at the tip.
 */

const MOTION = /* glsl */ `
uniform sampler2D tCut;
uniform vec2 uViewport;   // device pixels
uniform float uNear;      // full density inside this distance (m), thinning as (near/d)² beyond
uniform float uFar;       // strokes fade out by here; the glyph grid draws grass beyond
attribute vec4 iBlade;    // root xyz, height
attribute float iSeed;
varying float vDist;
varying float vAlong;
varying vec2 vLocal;      // pixels from the stroke's axis (x) or the drop's centre (xy)
varying float vSeed;
flat varying vec2 vRootPx;

// Same bend as BLADE_MOTION in world.ts (keep the two in step): returns the tip position.
vec3 bladeTip(vec3 gvBase, float bladeH) {
  float gust = gvFbm(gvBase.xz * 0.07 - uWindPhase);
  float flutter = sin(uTime * 2.3 + gvBase.x * 0.9 + gvBase.z * 0.6) * 0.12;
  vec2 bend = uWind * (gust * gust * 1.6 + flutter);
  vec2 away = gvBase.xz - uPlayer.xz;
  float d = length(away);
  bend += away / max(d, 1e-3) * smoothstep(1.4, 0.2, d) * 1.6;
  float standing = 1.0 - 0.82 * texture2D(tCut, ${MEADOW_UV}).r;
  // Each stroke also keeps a lean of its own, so the field is not combed one way.
  float h1 = gvHash(gvBase.xz * 3.1), h2 = gvHash(gvBase.zx * 2.7 + 5.0);
  bend += (vec2(h1, h2) - 0.5) * 0.9;
  return gvBase + vec3(bend.x * bladeH * 0.8, bladeH - dot(bend, bend) * bladeH * 0.18, bend.y * bladeH * 0.8) * standing;
}

vec2 toPx(vec4 clip) { return clip.xy / clip.w * 0.5 * uViewport; }
`;

const BLADE_VERT = COMMON + MOTION + /* glsl */ `
uniform float uWidth;
uniform float uMaxLen;    // longest stroke on screen (px): near blades show only their upper part
uniform float uDensity;   // fraction of blades drawn at full density
void main() {
  vec3 base = iBlade.xyz;
  float dist = distance(base, cameraPosition);
  float keep = step(iSeed, uDensity * min(1.0, (uNear * uNear) / (dist * dist))) * step(dist, uFar);
  vec3 tip = bladeTip(base, iBlade.w);
  vec3 root = mix(base, tip, 0.12);
  vec4 a = projectionMatrix * viewMatrix * vec4(root, 1.0);
  vec4 b = projectionMatrix * viewMatrix * vec4(tip, 1.0);
  if (keep < 0.5 || a.w < 0.2 || b.w < 0.2) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 sa = toPx(a), sb = toPx(b);
  vec2 dir = sb - sa;
  float len = length(dir);
  dir = len > 1e-3 ? dir / len : vec2(0.0, 1.0);
  float cap = uMaxLen * mix(0.6, 1.0, fract(iSeed * 31.7));
  if (len > cap) { float f = 1.0 - cap / len; sa = mix(sa, sb, f); a = mix(a, b, f); root = mix(root, tip, f); }
  vec2 side = vec2(-dir.y, dir.x);
  float half_ = uWidth * 0.5 + 1.0; // one pixel of margin for the anti-aliased edge
  vec4 clip = mix(a, b, position.y);
  vec2 px = mix(sa, sb, position.y) + side * position.x * half_ + dir * (position.y * 2.0 - 1.0) * 0.5;
  gl_Position = vec4(px / (0.5 * uViewport) * clip.w, clip.z, clip.w);
  vLocal = vec2(position.x * half_, 0.0);
  vAlong = position.y;
  vDist = mix(distance(root, cameraPosition), distance(tip, cameraPosition), position.y);
  vSeed = iSeed;
  vRootPx = sa + 0.5 * uViewport;
}`;

const DEW_VERT = COMMON + MOTION + /* glsl */ `
uniform float uDewSize;   // drop sprite half-size (px)
uniform float uDewRate;   // fraction of stroke blades that carry a drop
uniform float uDensity;
void main() {
  vec3 base = iBlade.xyz;
  float dist = distance(base, cameraPosition);
  float pick = fract(iSeed * 97.31);
  float keep = step(pick, uDewRate) * step(iSeed, uDensity * min(1.0, (uNear * uNear) / (dist * dist))) * step(dist, uFar);
  vec3 tip = bladeTip(base, iBlade.w);
  vec4 b = projectionMatrix * viewMatrix * vec4(tip, 1.0);
  if (keep < 0.5 || b.w < 0.2) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 px = toPx(b) + position.xy * uDewSize;
  gl_Position = vec4(px / (0.5 * uViewport) * b.w, b.z, b.w);
  vLocal = position.xy * uDewSize;
  vAlong = 1.0;
  vDist = distance(tip, cameraPosition);
  vSeed = iSeed;
  vRootPx = toPx(projectionMatrix * viewMatrix * vec4(base, 1.0)) + 0.5 * uViewport;
}`;

const FRAG_HEAD = /* glsl */ `
precision highp float;
uniform sampler2D tInfo;
uniform sampler2D tGridCol;
uniform sampler2D tGridInf;
uniform vec2 uOffset;
uniform vec2 uCell;
uniform vec2 uGrid;
uniform float uTime;
varying float vDist;
varying float vAlong;
varying vec2 vLocal;
varying float vSeed;
flat varying vec2 vRootPx;
out vec4 oFrag;

vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

// Drop fragments the scene hides; returns the lit grid colour at the blade's root.
vec4 visibleRootColour() {
  vec2 px = gl_FragCoord.xy - uOffset;
  vec2 size = uGrid * uCell;
  if (any(lessThan(px, vec2(0.0))) || any(greaterThanEqual(px, size))) discard;
  float sceneDist = texture(tInfo, px / size).g;
  if (vDist > sceneDist * 1.03 + 0.3) discard;
  ivec2 rc = clamp(ivec2((vRootPx - uOffset) / uCell), ivec2(0), ivec2(uGrid) - 1);
  return vec4(texelFetch(tGridCol, rc, 0).rgb, texelFetch(tGridInf, rc, 0).r);
}`;

const BLADE_FRAG = FRAG_HEAD + /* glsl */ `
uniform float uWidth;
uniform float uGain;
uniform float uFar;
void main() {
  vec4 root = visibleRootColour();
  float cov = clamp(uWidth * 0.5 + 0.5 - abs(vLocal.x), 0.0, 1.0);
  // Lit colour, lifted like the glyphs are (density no longer carries the shading), then varied per blade.
  vec3 c = root.rgb;
  float l = max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.004);
  if (int(root.a + 0.5) != ${MAT.grass} && int(root.a + 0.5) != ${MAT.flower}) c = mix(c, vec3(0.05, 0.12, 0.04) * l * 8.0, 0.6);
  // Muted sage rather than lime: pull toward the cell's own grey, then vary brightness per blade.
  c = mix(vec3(l), c, 0.6);
  c *= uGain * pow(l, -0.45) * mix(0.35, 1.2, vSeed) * mix(0.5, 1.0, vAlong);
  c /= max(1.0, max(c.r, max(c.g, c.b)));
  float fade = 1.0 - smoothstep(uFar * 0.6, uFar, vDist);
  oFrag = vec4(toSRGB(c), cov * fade);
}`;

const DEW_FRAG = FRAG_HEAD + /* glsl */ `
uniform float uDew;      // 0..1: how much dew shows (night, dawn, after rain)
uniform float uDewSize;
void main() {
  vec4 root = visibleRootColour();
  vec2 d = vLocal;
  float ring = 1.0 - smoothstep(0.35, 0.95, abs(length(d) - uDewSize * 0.55));
  float arm = min(abs(d.x), abs(d.y));
  float diag = min(abs(d.x - d.y), abs(d.x + d.y)) * 0.7071;
  float star = max(1.0 - smoothstep(0.3, 0.9, arm), (1.0 - smoothstep(0.3, 0.9, diag)) * step(length(d), uDewSize * 0.6));
  star *= 1.0 - smoothstep(uDewSize * 0.7, uDewSize, length(d));
  float shape = vSeed > 0.5 ? ring : star;
  float tw = smoothstep(0.25, 1.0, 0.5 + 0.5 * sin(uTime * (0.8 + vSeed * 2.5) + vSeed * 91.0));
  // A touch of the local light colour (fire turns nearby drops gold), mostly cool white.
  vec3 lit = root.rgb / max(1e-3, max(root.r, max(root.g, root.b)));
  vec3 c = mix(vec3(0.85, 0.92, 1.0), lit, 0.3);
  oFrag = vec4(toSRGB(c), shape * tw * uDew);
}`;

export class GrassStrokes implements AsciiOverlay {
  readonly scene = new THREE.Scene();
  /** Device-pixel stroke width. */
  width = 1.2;
  gain = 2.1;
  /** Fraction of the stroke blades drawn up close. */
  density = 1.0;
  /** Longest stroke, in cell heights. */
  maxLen = 2.0;
  /** Full density within this distance (m). */
  near = 10;
  /** Strokes end here; the renderer hands grass back to glyphs from about this distance. */
  far = 34;
  /** Dew visibility, 0..1 (set each frame from the environment). */
  dew = 0.6;
  private readonly bladeMat: THREE.ShaderMaterial;
  private readonly dewMat: THREE.ShaderMaterial;
  private readonly uniforms: Record<string, THREE.IUniform>;

  constructor(blades: Float32Array, cut: GrassCut) {
    const n = blades.length / 5;
    const inst = new THREE.InstancedInterleavedBuffer(blades, 5, 1);
    const withInstances = (g: THREE.InstancedBufferGeometry) => {
      g.setAttribute('iBlade', new THREE.InterleavedBufferAttribute(inst, 4, 0));
      g.setAttribute('iSeed', new THREE.InterleavedBufferAttribute(inst, 1, 4));
      g.instanceCount = n;
      return g;
    };
    // Unit quads: blade (x across −1..1, y along 0..1) and dew sprite (−1..1 square).
    const blade = withInstances(new THREE.InstancedBufferGeometry());
    blade.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
    blade.setIndex([0, 1, 2, 0, 2, 3]);
    const dew = withInstances(new THREE.InstancedBufferGeometry());
    dew.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    dew.setIndex([0, 1, 2, 0, 2, 3]);

    this.uniforms = {
      ...shared,
      tCut: { value: cut.texture },
      uViewport: { value: new THREE.Vector2() },
      uNear: { value: this.near }, uFar: { value: this.far },
      uWidth: { value: this.width }, uGain: { value: this.gain }, uMaxLen: { value: 20 }, uDensity: { value: this.density },
      uDew: { value: this.dew }, uDewSize: { value: 3.5 }, uDewRate: { value: 0.12 },
      tInfo: { value: null }, tGridCol: { value: null }, tGridInf: { value: null },
      uOffset: { value: new THREE.Vector2() }, uCell: { value: new THREE.Vector2() }, uGrid: { value: new THREE.Vector2() },
    };
    const material = (vertexShader: string, fragmentShader: string) =>
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms: this.uniforms,
        transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      });
    this.bladeMat = material(BLADE_VERT, BLADE_FRAG);
    this.dewMat = material(DEW_VERT, DEW_FRAG);
    for (const [g, m] of [[blade, this.bladeMat], [dew, this.dewMat]] as const) {
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
  }

  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, ascii: AsciiRenderer): void {
    const u = this.uniforms;
    const t = ascii.textures, p = ascii.placement;
    renderer.getDrawingBufferSize(u.uViewport.value);
    u.tInfo.value = t.sceneInfo;
    u.tGridCol.value = t.gridCol;
    u.tGridInf.value = t.gridInf;
    u.uOffset.value.copy(p.offset);
    u.uCell.value.copy(p.cell);
    u.uGrid.value.copy(p.grid);
    const dpr = renderer.getPixelRatio();
    u.uWidth.value = this.width * Math.max(1, dpr * 0.8);
    u.uDewSize.value = 3.5 * Math.max(1, dpr * 0.8);
    u.uGain.value = this.gain;
    u.uMaxLen.value = this.maxLen * p.cell.y;
    u.uDensity.value = this.density;
    u.uNear.value = this.near;
    u.uFar.value = this.far;
    u.uDew.value = this.dew;
    renderer.render(this.scene, camera);
  }
}
