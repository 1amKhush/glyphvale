import * as THREE from 'three';
import { MAT, MAT_COUNT } from './gvMaterial';
import { buildAtlas, RAMP_LEN, STYLES, type GlyphAtlas } from './glyphs';

/** Scene texels per cell along each axis: the scene is rendered at (cols·S) × (rows·S). */
const S = 4;

const DEFS = `#define S ${S}\n#define NM ${MAT_COUNT}\n#define RL ${RAMP_LEN}\n#define HERO ${MAT.hero}\n#define GRASS ${MAT.grass}\n#define FX ${MAT.fx}\n#define ENEMY ${MAT.enemy}\n#define RAIN ${MAT.rain}\n#define FLOWER ${MAT.flower}\n`;

const VERT = /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Luminance Reinhard (white point 3): compresses brightness but keeps hue and saturation. */
const TONEMAP = /* glsl */ `
vec3 tonemap(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float lt = l * (1.0 + l / 9.0) / (1.0 + l);
  vec3 t = c * (lt / max(l, 1e-5));
  t = mix(vec3(lt), t, 1.2);
  return clamp(t / max(1.0, max(t.r, max(t.g, t.b))), 0.0, 1.0);
}`;

/** Pass 1 (grid resolution): reduce S×S scene texels to one cell. */
const GRID_FRAG = DEFS + TONEMAP + /* glsl */ `
precision highp float;
precision highp int;
uniform sampler2D tColor;
uniform sampler2D tInfo;
uniform float uExposure;
uniform float uTapAspect;
uniform vec3 uGain[NM];
layout(location = 0) out vec4 oCol;
layout(location = 1) out vec4 oInf;
layout(location = 2) out vec4 oAux; // rgb: bloom source (HDR above threshold), a: mean view distance
uniform float uBloomThreshold;

void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  vec4 col4[S * S];
  vec4 inf4[S * S];
  float votes[NM];
  for (int m = 0; m < NM; m++) votes[m] = 0.0;
  for (int j = 0; j < S; j++) for (int i = 0; i < S; i++) {
    ivec2 t = cell * S + ivec2(i, j);
    col4[j * S + i] = texelFetch(tColor, t, 0);
    inf4[j * S + i] = texelFetch(tInfo, t, 0);
    votes[clamp(int(inf4[j * S + i].r + 0.5), 0, NM - 1)] += 1.0;
  }
  int best = 0;
  for (int m = 1; m < NM; m++) if (votes[m] > votes[best]) best = m;
  if (votes[FLOWER] >= 1.0) best = FLOWER; // a single flower head lights its cell
  if (votes[RAIN] >= 1.0) best = RAIN;   // thin streaks: one texel shows a drop
  if (votes[ENEMY] >= 2.0) best = ENEMY; // characters win their cells over scenery: readability first
  if (votes[HERO] >= 2.0) best = HERO;
  if (votes[FX] >= 1.0) best = FX;     // particles are tiny; one texel is enough to show them

  vec3 col = vec3(0.0), behind = vec3(0.0);
  float variant = 0.0, anim = 0.0, n = 0.0, dSum = 0.0, nBehind = 0.0;
  vec2 gDepth = vec2(0.0), gMask = vec2(0.0);
  for (int k = 0; k < S * S; k++) {
    vec2 off = vec2(float(k % S), float(k / S)) - float(S - 1) * 0.5;
    float mine = float(int(inf4[k].r + 0.5) == best);
    col += col4[k].rgb * mine;
    float other = float(int(inf4[k].r + 0.5) != RAIN);
    behind += col4[k].rgb * other;
    nBehind += other;
    variant += inf4[k].b * mine;
    anim += inf4[k].a * mine;
    n += mine;
    gMask += off * mine;
    gDepth += off * inf4[k].g;
    dSum += inf4[k].g;
  }
  col /= n; variant /= n; anim /= n;
  // A rain cell keeps the scene behind it as its colour; the streak glyph is tinted separately.
  if (best == RAIN && nBehind > 0.0) col = behind / nBehind;

  // Silhouettes: depth that a plane cannot explain (slopes are planar, occlusion edges are not).
  float offSq = float(S) * float(S * S * S - S) / 12.0; // Σ off² per axis
  float dMean = dSum / float(S * S);
  vec2 slope = gDepth / offSq;
  float resid = 0.0;
  for (int k = 0; k < S * S; k++) {
    vec2 off = vec2(float(k % S), float(k / S)) - float(S - 1) * 0.5;
    resid = max(resid, abs(inf4[k].g - dMean - dot(slope, off)));
  }
  float edge = 0.0;
  if (uGain[best].z > 0.5 && resid / max(dMean, 0.05) > 0.06) {
    vec2 g = length(gDepth) > 1e-4 ? gDepth : -gMask; // gradient points away from this surface
    g.x *= uTapAspect;                                // taps are not square on screen
    float lineAngle = mod(atan(g.y, g.x) + 1.5707963, 3.1415926);
    edge = float(int(floor(lineAngle / 0.7853982 + 0.5)) % 4 + 1);
  }

  vec3 hdr = col * uExposure;
  vec3 tm = tonemap(hdr);
  oCol = vec4(tm, dot(tm, vec3(0.2126, 0.7152, 0.0722)));
  oInf = vec4(float(best), variant, anim, edge);
  // Bloom source: whatever is brighter than the threshold, from every texel (not just the winner),
  // so a spark or ember too small to win its cell still glows.
  vec3 glow = vec3(0.0);
  for (int k = 0; k < S * S; k++) {
    vec3 h = col4[k].rgb * uExposure;
    float l = max(h.r, max(h.g, h.b));
    int mk = int(inf4[k].r + 0.5);
    // Emitters glow (particles, flames, sparks); lit surfaces only when far past the threshold,
    // and characters never: a lantern-lit cloak must stay a cloak, not a blur.
    float w = mk == FX ? 1.0 : (mk == HERO || mk == ENEMY ? 0.0 : 0.35);
    glow += h * w * max(l - uBloomThreshold, 0.0) / max(l, 1e-4);
  }
  oAux = vec4(glow / float(S * S), dMean);
}`;

/** Pass 2 (grid resolution): pick a glyph per cell, with hysteresis against last frame. */
const SELECT_FRAG = DEFS + /* glsl */ `
precision highp float;
precision highp int;
uniform sampler2D tGridCol;
uniform sampler2D tGridInf;
uniform sampler2D tPrev;
uniform sampler2D tLookup;
uniform vec4 uLevel[NM];
uniform float uHyst;
uniform float uLean; // +1: wind leans grass toward screen right, −1: left
uniform float uRainSlant; // 0: |, +1: falls toward screen right (\\), −1: toward left (/)
out vec4 oState;

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 gc = texelFetch(tGridCol, c, 0);
  vec4 gi = texelFetch(tGridInf, c, 0);
  vec4 pv = texelFetch(tPrev, c, 0);
  int m = int(gi.r + 0.5);
  vec4 L = uLevel[m];
  float t = pow(clamp(gc.a, 0.0, 1.0), 1.0 / 2.2) * L.x + gi.b * L.y + (gi.g - 0.5) * L.z + L.w;
  float levelF = smoothstep(0.08, 0.92, t) * float(RL - 1); // contrast curve spreads mid-tones
  float level = floor(levelF + 0.5);
  if (int(pv.b + 0.5) == m && abs(levelF - pv.g) < 0.5 + uHyst) level = pv.g;
  int e = int(gi.a + 0.5);
  int column = e > 0 ? RL + e - 1 : int(level);
  // Gusts lean lit grass with the wind: waves of / or \ roll across the field.
  if (m == GRASS && gi.b > 0.62 && level >= float(RL - 1) * 0.45) column = RL + (uLean > 0.0 ? 1 : 3);
  if (m == RAIN) column = RL + 2 + int(uRainSlant);
  float glyph = floor(texelFetch(tLookup, ivec2(column, m), 0).r * 255.0 + 0.5);
  oState = vec4(glyph, level, float(m), 1.0);
}`;

/** Bloom blur (grid resolution, separable 9-tap Gaussian, linear taps). */
const BLUR_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tSrc;
uniform vec2 uDir; // one texel along the blur axis, in UV
uniform vec2 uSize;
out vec4 oCol;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 c = texture(tSrc, uv).rgb * 0.2270270;
  c += (texture(tSrc, uv + uDir * 1.3846154).rgb + texture(tSrc, uv - uDir * 1.3846154).rgb) * 0.3162162;
  c += (texture(tSrc, uv + uDir * 3.2307692).rgb + texture(tSrc, uv - uDir * 3.2307692).rgb) * 0.0702703;
  oCol = vec4(c, 1.0);
}`;

/** Pass 3 (screen resolution): draw glyphs. */
const COMPOSITE_FRAG = DEFS + TONEMAP + /* glsl */ `
precision highp float;
precision highp int;
uniform sampler2D tGridCol;
uniform sampler2D tState;
uniform sampler2D tAtlas;
uniform sampler2D tColor;
uniform vec2 uCell;
uniform vec2 uGrid;
uniform vec2 uOffset;
uniform float uAtlasCols;
uniform float uExposure;
uniform vec3 uGain[NM];
uniform int uMode;
uniform vec3 uRainColor;
uniform sampler2D tGridAux;
uniform sampler2D tBloom;
uniform float uBloom;
uniform float uStrokeFar;
uniform sampler2D tInfo;
uniform sampler2D tAtlasFine;
uniform sampler2D tLookup;
uniform vec2 uFineCell;
uniform vec4 uLevel[NM];
out vec4 oFrag;

// Characters get twice the glyph resolution of the world: each of their cells is split into 2×2
// half-size glyphs, each chosen from its own quarter of the scene texels. Returns false if this
// quarter shows none of the character (the cell's background shows instead).
bool fineGlyph(ivec2 c, ivec2 local, ivec2 cellPx, int m, out vec3 col, out float cov, out float lum) {
  ivec2 q = (local * 2) / cellPx;
  ivec2 fl = local - (q * cellPx) / 2;
  vec3 sc = vec3(0.0);
  float n = 0.0, variant = 0.0, anim = 0.0;
  for (int j = 0; j < S / 2; j++) for (int i = 0; i < S / 2; i++) {
    ivec2 t = c * S + q * (S / 2) + ivec2(i, j);
    vec4 inf = texelFetch(tInfo, t, 0);
    float mine = float(int(inf.r + 0.5) == m);
    sc += texelFetch(tColor, t, 0).rgb * mine;
    variant += inf.b * mine;
    anim += inf.a * mine;
    n += mine;
  }
  if (n < 0.5) return false;
  col = tonemap(sc / n * uExposure);
  lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  vec4 L = uLevel[m];
  float t = pow(clamp(lum, 0.0, 1.0), 1.0 / 2.2) * L.x + anim / n * L.y + (variant / n - 0.5) * L.z + L.w;
  int level = int(floor(smoothstep(0.08, 0.92, t) * float(RL - 1) + 0.5));
  int g = int(floor(texelFetch(tLookup, ivec2(level, m), 0).r * 255.0 + 0.5));
  ivec2 fc = ivec2(uFineCell);
  ivec2 ac = ivec2(g % int(uAtlasCols), g / int(uAtlasCols));
  cov = all(lessThan(fl, fc)) ? texelFetch(tAtlasFine, ac * fc + ivec2(fl.x, fc.y - 1 - fl.y), 0).r : 0.0;
  return true;
}

vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

void main() {
  vec2 px = gl_FragCoord.xy - uOffset;
  if (any(lessThan(px, vec2(0.0))) || any(greaterThanEqual(px, uGrid * uCell))) { oFrag = vec4(0.0, 0.0, 0.0, 1.0); return; }
  if (uMode == 1) {
    oFrag = vec4(toSRGB(tonemap(texture(tColor, px / (uGrid * uCell)).rgb * uExposure)), 1.0);
    return;
  }
  ivec2 cellPx = ivec2(uCell);
  ivec2 p = ivec2(px);
  ivec2 c = p / cellPx;
  ivec2 local = p - c * cellPx;
  vec4 st = texelFetch(tState, c, 0);
  vec4 gc = texelFetch(tGridCol, c, 0);
  int m = int(st.b + 0.5);
  int g = int(st.r + 0.5);
  ivec2 atlasCell = ivec2(g % int(uAtlasCols), g / int(uAtlasCols));
  float cov = texelFetch(tAtlas, atlasCell * cellPx + ivec2(local.x, cellPx.y - 1 - local.y), 0).r;

  vec3 col = gc.rgb;
  float lum = gc.a;
  if ((m == HERO || m == ENEMY) && uFineCell.x >= 3.0) {
    vec3 fcol; float fcov, flum;
    if (fineGlyph(c, local, cellPx, m, fcol, fcov, flum)) { col = fcol; cov = fcov; lum = flum; }
    else cov = 0.0;
  }
  // Glyph density already carries luminance, so lift dim glyphs: shadows stay readable instead of black.
  vec3 fg = col * uGain[m].x * pow(max(lum, 0.01), -0.35);
  fg /= max(1.0, max(fg.r, max(fg.g, fg.b))); // brighten without hue shift
  vec3 bg = col * uGain[m].y;
  if (m == RAIN) fg = uRainColor;
  // Near grass is drawn by the stroke pass: its cells keep only their dark ground, and glyphs fade in with distance.
  if (m == GRASS) cov *= smoothstep(uStrokeFar * 0.7, uStrokeFar, texelFetch(tGridAux, c, 0).a);
  vec3 outCol = mix(bg, fg, cov);
  // Soft-capped glow: strong emitters halo without washing out the glyphs they sit on.
  vec3 glow = texture(tBloom, (vec2(c) + (vec2(local) + 0.5) / vec2(cellPx)) / uGrid).rgb * uBloom;
  outCol += glow / (1.0 + 1.5 * max(glow.r, max(glow.g, glow.b)));
  oFrag = vec4(toSRGB(outCol), 1.0);
}`;

function fullscreenPass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  return { scene, uniforms };
}

function target(w: number, h: number, count = 1, linear = false): THREE.WebGLRenderTarget {
  const filter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  return new THREE.WebGLRenderTarget(w, h, {
    count,
    type: THREE.HalfFloatType,
    minFilter: filter,
    magFilter: filter,
    depthBuffer: count > 1,
  });
}

/** Something drawn on top of the glyphs at screen resolution (e.g. grass strokes), with access to the passes. */
export interface AsciiOverlay {
  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, ascii: AsciiRenderer): void;
}

export class AsciiRenderer {
  /** Cell size in CSS pixels. */
  cellCss = { w: 8, h: 14 };
  /** 0: ascii, 1: raw scene (debug). */
  mode = 0;
  hysteresis = 0.3;
  exposure = 1.5;
  /** Screen-space side the wind pushes grass toward (+1 right, −1 left). */
  lean = 1;
  /** Rain streak glyph: 0 for |, +1 for \, −1 for /. */
  rainSlant = 0;
  /** Rain glyph colour (display-referred). */
  readonly rainColor = new THREE.Color(0.6, 0.65, 0.75);
  cols = 0;
  rows = 0;

  /** Bloom strength (0 disables the blur passes). */
  bloom = 1.6;
  bloomThreshold = 1.4;
  /** Grass cells nearer than this (m) leave their blades to the stroke overlay. 0: glyphs everywhere. */
  strokeFar = 0;
  readonly overlays: AsciiOverlay[] = [];

  private sceneRT = target(1, 1, 2);
  private gridRT = target(1, 1, 3);
  private bloomA = target(1, 1, 1, true);
  private bloomB = target(1, 1, 1, true);
  private stateA = target(1, 1);
  private stateB = target(1, 1);
  private atlas: GlyphAtlas | null = null;
  private fineAtlas: GlyphAtlas | null = null;
  /** Half-size glyphs on characters (hero and enemies). */
  fineCharacters = true;
  private readonly quadCam = new THREE.Camera();
  private readonly gains = Array.from({ length: MAT_COUNT }, (_, m) => new THREE.Vector3(STYLES[m].fg, STYLES[m].bg, +STYLES[m].edges));
  private readonly levels = Array.from({ length: MAT_COUNT }, (_, m) => {
    const l = STYLES[m].level;
    return new THREE.Vector4(l.lum, l.anim, l.variant, l.bias);
  });

  private readonly grid = fullscreenPass(GRID_FRAG, {
    tColor: { value: null }, tInfo: { value: null },
    uExposure: { value: 1 }, uTapAspect: { value: 1 }, uGain: { value: this.gains }, uBloomThreshold: { value: 1 },
  });
  private readonly blur = fullscreenPass(BLUR_FRAG, { tSrc: { value: null }, uDir: { value: new THREE.Vector2() }, uSize: { value: new THREE.Vector2() } });
  private readonly select = fullscreenPass(SELECT_FRAG, {
    tGridCol: { value: null }, tGridInf: { value: null }, tPrev: { value: null }, tLookup: { value: null },
    uLevel: { value: this.levels }, uHyst: { value: 0 }, uLean: { value: 1 }, uRainSlant: { value: 0 },
  });
  private readonly composite = fullscreenPass(COMPOSITE_FRAG, {
    tGridCol: { value: null }, tState: { value: null }, tAtlas: { value: null }, tColor: { value: null },
    uCell: { value: new THREE.Vector2() }, uGrid: { value: new THREE.Vector2() }, uOffset: { value: new THREE.Vector2() },
    uAtlasCols: { value: 16 }, uExposure: { value: 1 }, uGain: { value: this.gains }, uMode: { value: 0 },
    uRainColor: { value: this.rainColor },
    tGridAux: { value: null }, tBloom: { value: null }, uBloom: { value: 1 }, uStrokeFar: { value: 0 },
    tInfo: { value: null }, tAtlasFine: { value: null }, tLookup: { value: null }, uFineCell: { value: new THREE.Vector2() },
    uLevel: { value: this.levels },
  });

  constructor(private readonly renderer: THREE.WebGLRenderer) {}

  /** The glyph grid in CSS pixels from the top-left corner, for snapping DOM overlays to cells. */
  readonly gridRect = { x: 0, y: 0, cellW: 8, cellH: 14 };

  /** Textures the overlays read: scene info (S texels per cell) and the grid passes. */
  get textures() {
    const [gridCol, gridInf, gridAux] = this.gridRT.textures;
    return { sceneInfo: this.sceneRT.textures[1], gridCol, gridInf, gridAux };
  }

  /** Grid placement on the canvas in device pixels (offset from the bottom-left, cell size, grid size in cells). */
  get placement() {
    const u = this.composite.uniforms;
    return { offset: u.uOffset.value as THREE.Vector2, cell: u.uCell.value as THREE.Vector2, grid: u.uGrid.value as THREE.Vector2 };
  }

  /** Aspect ratio of the area the grid covers; use it for the scene camera. */
  get aspect(): number {
    return (this.cols * this.cellCss.w) / (this.rows * this.cellCss.h);
  }

  /** Call after the canvas or cell size changes. */
  resize(): void {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const dpr = this.renderer.getPixelRatio();
    const cw = Math.round(this.cellCss.w * dpr), ch = Math.round(this.cellCss.h * dpr);
    this.cols = Math.floor(size.x / cw);
    this.rows = Math.floor(size.y / ch);

    this.sceneRT.setSize(this.cols * S, this.rows * S);
    this.gridRT.setSize(this.cols, this.rows);
    this.bloomA.setSize(this.cols, this.rows);
    this.bloomB.setSize(this.cols, this.rows);
    this.stateA.setSize(this.cols, this.rows);
    this.stateB.setSize(this.cols, this.rows);

    this.atlas?.texture.dispose();
    this.atlas?.lookup.dispose();
    this.atlas = buildAtlas(cw, ch);
    this.fineAtlas?.texture.dispose();
    this.fineAtlas?.lookup.dispose();
    this.fineAtlas = buildAtlas(cw >> 1, ch >> 1);

    const u = this.composite.uniforms;
    u.uCell.value.set(cw, ch);
    u.uGrid.value.set(this.cols, this.rows);
    u.uOffset.value.set(Math.floor((size.x - this.cols * cw) / 2), Math.floor((size.y - this.rows * ch) / 2));
    Object.assign(this.gridRect, {
      x: u.uOffset.value.x / dpr,
      y: (size.y - this.rows * ch - u.uOffset.value.y) / dpr, // offset is measured from the bottom
      cellW: cw / dpr,
      cellH: ch / dpr,
    });
    u.uAtlasCols.value = this.atlas.cols;
    u.tAtlas.value = this.atlas.texture;
    u.tAtlasFine.value = this.fineAtlas.texture;
    u.tLookup.value = this.atlas.lookup;
    u.uFineCell.value.set(this.fineCharacters ? cw >> 1 : 0, ch >> 1);
    this.select.uniforms.tLookup.value = this.atlas.lookup;
    this.grid.uniforms.uTapAspect.value = ch / cw;
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    const r = this.renderer;
    r.setRenderTarget(this.sceneRT);
    r.render(scene, camera);

    const [color, info] = this.sceneRT.textures;
    this.grid.uniforms.tColor.value = color;
    this.grid.uniforms.tInfo.value = info;
    this.grid.uniforms.uExposure.value = this.exposure;
    this.grid.uniforms.uBloomThreshold.value = this.bloomThreshold;
    r.setRenderTarget(this.gridRT);
    r.render(this.grid.scene, this.quadCam);

    const [gridCol, gridInf, gridAux] = this.gridRT.textures;
    let bloomTex: THREE.Texture = this.bloomA.texture;
    if (this.bloom > 0) {
      const b = this.blur.uniforms;
      b.uSize.value.set(this.cols, this.rows);
      b.tSrc.value = gridAux;
      b.uDir.value.set(1 / this.cols, 0);
      r.setRenderTarget(this.bloomA);
      r.render(this.blur.scene, this.quadCam);
      b.tSrc.value = this.bloomA.texture;
      b.uDir.value.set(0, 1 / this.rows);
      r.setRenderTarget(this.bloomB);
      r.render(this.blur.scene, this.quadCam);
      bloomTex = this.bloomB.texture;
    }
    const sel = this.select.uniforms;
    sel.tGridCol.value = gridCol;
    sel.tGridInf.value = gridInf;
    sel.tPrev.value = this.stateA.texture;
    sel.uHyst.value = this.hysteresis;
    sel.uLean.value = this.lean;
    sel.uRainSlant.value = this.rainSlant;
    r.setRenderTarget(this.stateB);
    r.render(this.select.scene, this.quadCam);

    const comp = this.composite.uniforms;
    comp.tGridCol.value = gridCol;
    comp.tState.value = this.stateB.texture;
    comp.tColor.value = color;
    comp.tInfo.value = info;
    comp.uExposure.value = this.exposure;
    comp.uMode.value = this.mode;
    comp.tGridAux.value = gridAux;
    comp.tBloom.value = bloomTex;
    comp.uBloom.value = this.bloom;
    comp.uStrokeFar.value = this.mode === 0 ? this.strokeFar : 0;
    r.setRenderTarget(null);
    r.render(this.composite.scene, this.quadCam);
    if (this.mode === 0 && this.overlays.length) {
      const auto = r.autoClear;
      r.autoClear = false;
      for (const o of this.overlays) o.draw(r, camera, this);
      r.autoClear = auto;
    }

    [this.stateA, this.stateB] = [this.stateB, this.stateA];
  }
}
