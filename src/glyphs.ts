import * as THREE from 'three';
import fontRegular from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?url';
import fontBold from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2?url';
import { MAT, MAT_COUNT } from './gvMaterial';

const FAMILY = 'GV Mono';

/** Glyphs per luminance ramp after resampling. */
export const RAMP_LEN = 16;
/** Silhouette glyphs, ordered by line angle: 0°, 45°, 90°, 135°. */
const EDGE_CHARS = ['-', '/', '|', '\\'];

export interface MatStyle {
  /** Candidate glyphs in any order; sorted by measured ink coverage at build time. */
  ramp: string;
  bold?: boolean;
  /** level = lum·lum + anim·anim + (variant − ½)·variant + bias, in [0, 1]. */
  level: { lum: number; anim: number; variant: number; bias: number };
  /** Glyph colour gain and cell background gain, relative to the lit cell colour. */
  fg: number;
  bg: number;
  /** Draw depth silhouettes with line glyphs. */
  edges: boolean;
}

/** The look of every material lives here. */
export const STYLES: Record<number, MatStyle> = {
  [MAT.sky]: { ramp: " .'`-~", level: { lum: 0, anim: 1.1, variant: 0.15, bias: 0 }, fg: 1.4, bg: 0.55, edges: false },
  [MAT.dirt]: { ramp: " .,:;'`-~", level: { lum: 1, anim: 0, variant: 0.45, bias: -0.2 }, fg: 1.3, bg: 0.025, edges: false },
  // Far grass only (near grass is drawn as strokes): sparse ticks that recede, not a wall of glyphs.
  [MAT.grass]: { ramp: ` .,'\`";:!|/v`, level: { lum: 0.95, anim: 0.2, variant: 0.55, bias: -0.22 }, fg: 1.55, bg: 0.03, edges: false },
  [MAT.stone]: { ramp: ' .,:;-=+*ixzXY#%&@', level: { lum: 1.05, anim: 0, variant: 0.35, bias: -0.12 }, fg: 1.7, bg: 0.05, edges: true },
  [MAT.bark]: { ramp: ':;|!lI][H#', level: { lum: 1, anim: 0, variant: 0.25, bias: 0.05 }, fg: 1.8, bg: 0.06, edges: true },
    // Canopies as dense running text, like a page of type in the dark.
  [MAT.foliage]: { ramp: ".,:;-=+*oaszcxvnurqpdbkhwmZO0QB8&%$#@MW", level: { lum: 1.1, anim: 0.15, variant: 0.5, bias: 0 }, fg: 2.1, bg: 0.04, edges: false },
  [MAT.water]: { ramp: ' .,-~=^', level: { lum: 0.45, anim: 0.75, variant: 0, bias: -0.05 }, fg: 2.0, bg: 0.05, edges: false },
  [MAT.hero]: { ramp: '.:-=+*oxzsaeXYO0Q#%&@BM', bold: true, level: { lum: 0.95, anim: 0, variant: 0.1, bias: 0.12 }, fg: 2.3, bg: 0.05, edges: false },
  [MAT.enemy]: { ramp: '.:;-=+*ixzXZ0O#%&@', level: { lum: 0.9, anim: 0, variant: 0.15, bias: 0.12 }, fg: 2.3, bg: 0.1, edges: true },
  // Rain draws its slanted streak glyph (see the select pass) over the scene colour behind it.
  [MAT.rain]: { ramp: ".'|", level: { lum: 1, anim: 0, variant: 0, bias: 0 }, fg: 1, bg: 0.06, edges: false },
  // Falling water: vertical streak glyphs.
  [MAT.fall]: { ramp: ".':;!|", level: { lum: 0.5, anim: 0.75, variant: 0, bias: 0.05 }, fg: 2.3, bg: 0.12, edges: false },
  // Flower heads: tiny but bright, so they win their cell (see the grid pass).
  [MAT.flower]: { ramp: ".,'*o", level: { lum: 0.7, anim: 0, variant: 0.3, bias: 0.25 }, fg: 2.4, bg: 0.03, edges: false },
  [MAT.fx]: { ramp: ".'`,*+", bold: true, level: { lum: 0.8, anim: 0, variant: 0.3, bias: 0.15 }, fg: 2.6, bg: 0.05, edges: false }, // bloom supplies the glow
};

export async function loadFonts(): Promise<void> {
  const faces = [
    new FontFace(FAMILY, `url(${fontRegular})`, { weight: '400' }),
    new FontFace(FAMILY, `url(${fontBold})`, { weight: '700' }),
  ];
  await Promise.all(faces.map((f) => f.load()));
  for (const f of faces) document.fonts.add(f);
}

export interface GlyphAtlas {
  /** White-on-black glyph cells, exactly cellW × cellH device pixels each. */
  texture: THREE.CanvasTexture;
  cols: number;
  /** Row per material: RAMP_LEN ramp glyph indices followed by the 4 edge glyph indices. */
  lookup: THREE.DataTexture;
}

/** Rasterises every glyph the styles use at the exact device cell size, then builds the lookup table. */
export function buildAtlas(cellW: number, cellH: number): GlyphAtlas {
  const keys: string[] = [' 0']; // index 0 is always blank
  const indexOf = (ch: string, bold: boolean): number => {
    const k = ch + (bold ? '1' : '0');
    let i = keys.indexOf(k);
    if (i < 0) i = keys.push(k) - 1;
    return i;
  };
  for (let m = 0; m < MAT_COUNT; m++) {
    const s = STYLES[m];
    for (const ch of [...s.ramp, ...EDGE_CHARS]) indexOf(ch, !!s.bold);
  }

  const cols = 16;
  const rows = Math.ceil(keys.length / cols);
  const canvas = document.createElement('canvas');
  canvas.width = cols * cellW;
  canvas.height = rows * cellH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const fontPx = Math.floor(Math.min(cellH * 0.95, cellW / 0.6));
  const baseline = Math.round((cellH + fontPx * 0.73) / 2); // centre the cap height in the cell

  keys.forEach((k, i) => {
    const x = (i % cols) * cellW, y = Math.floor(i / cols) * cellH;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, cellW, cellH);
    ctx.clip();
    ctx.font = `${k[1] === '1' ? 700 : 400} ${fontPx}px "${FAMILY}"`;
    ctx.fillText(k[0], x + cellW / 2, y + baseline);
    ctx.restore();
  });

  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const coverage = keys.map((_, i) => {
    const x0 = (i % cols) * cellW, y0 = Math.floor(i / cols) * cellH;
    let sum = 0;
    for (let y = y0; y < y0 + cellH; y++) for (let x = x0; x < x0 + cellW; x++) sum += pixels[(y * canvas.width + x) * 4];
    return sum;
  });

  const width = RAMP_LEN + EDGE_CHARS.length;
  const data = new Uint8Array(width * MAT_COUNT * 4);
  for (let m = 0; m < MAT_COUNT; m++) {
    const s = STYLES[m];
    const sorted = [...new Set(s.ramp)].map((ch) => indexOf(ch, !!s.bold)).sort((a, b) => coverage[a] - coverage[b]);
    const row = [
      ...Array.from({ length: RAMP_LEN }, (_, k) => sorted[Math.round((k * (sorted.length - 1)) / (RAMP_LEN - 1))]),
      ...EDGE_CHARS.map((ch) => indexOf(ch, !!s.bold)),
    ];
    row.forEach((g, x) => (data[(m * width + x) * 4] = g));
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  const lookup = new THREE.DataTexture(data, width, MAT_COUNT);
  lookup.needsUpdate = true;
  return { texture, cols, lookup };
}
