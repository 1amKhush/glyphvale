# glyphvale

A small action-adventure in the browser, drawn entirely in glyphs. A real 3D valley (meadow, cliff,
waterfall, cave, day/night, rain) is rendered off-screen and turned into text every frame: each
material has its own glyph set, grass is drawn as pen strokes, and characters get half-size glyphs
for detail.

Wake the three rune-stones (the cave, the falls, the knoll), take their elemental runes, then face
the hollow warden in the stone circle.

## Quick start

You need **Node 20.19+** (22 recommended; `nvm use` picks it up from `.nvmrc`) and a WebGL2 browser.

```sh
npm install
npm start          # opens http://localhost:5173
```

That's all. Click into the page to lock the mouse; Esc pauses.

## Controls

| Key | Action |
|---|---|
| W A S D | move |
| Shift | run |
| Space | dodge |
| Left click / J | attack (3-hit combo) |
| E | awaken a rune-stone |
| 1 2 3 / Q | pick or cycle runes (once found) |
| Mouse | look (click to lock; drag works too) |
| Esc / P | pause, settings |
| T | +1 hour · R toggle rain (world toys) |

Settings (pause menu): glyph size, volume, mouse sensitivity, fps readout. They are saved in the
browser, and so is your progress (`?fresh` starts over).

## URL flags

Handy for testing and screenshots: `http://localhost:5173/?play&time=21`

| Flag | Effect |
|---|---|
| `play` | skip the title screen |
| `time=H` | start at hour H (0–24) |
| `rain=0..1` | fix the weather |
| `pos=x,z` | start position |
| `cam=yaw,pitch,dist` | camera |
| `fresh` | clear saved progress |
| `awake=N` | start with N stones awake |
| `god` | no damage |
| `debug` | fps and debug readout (also F) |
| `bench` | measure frame cost after 3 s (written to `document.body.dataset`) |
| `nostrokes` | glyph-only grass, for comparison |
| `grass=N` | number of grass blades (default 160000) |

Debug keys: V raw 3D view, `[` `]` glyph size, H toggle glyph hysteresis.

## Scripts

| Command | What it does |
|---|---|
| `npm start` | dev server, opens the browser |
| `npm run build` | type-check and build to `dist/` (static files, host anywhere) |
| `npm run preview` | serve the built `dist/` |
| `npm run shot -- "?play&time=21" shots/night.png 1280x720` | headless screenshot (default `shots/shot.png`) |
| `npm run bench` | frame cost at 1080p (budget 16.6 ms) |
| `npm run soak -- 30` | 30 s of random input: fps, worst frame, page errors |
| `npm run check` | type-check and a 20 s soak (fails on any page error) |

The headless tools start their own dev server and need Chrome or Chromium installed. Set
`CHROME=/path/to/chrome` if it isn't on your PATH.

## How it works

`src/ascii.ts` is the renderer. Every world material writes its material id, view distance, a
world-anchored variant and an animated value into a second render target (`gvMaterial.ts`). The
scene is rendered at 4×4 texels per glyph cell. Then:

1. **Grid pass**: each cell takes the majority material of its texels, averages colour and
   detects depth silhouettes. It also writes a bloom bright-pass.
2. **Select pass**: picks a glyph from the material's ramp (`glyphs.ts`), with hysteresis so cells
   don't shimmer.
3. **Bloom**: a separable blur at grid resolution.
4. **Composite**: draws the glyphs from a font atlas. Hero and enemy cells split into 2×2
   half-size glyphs.
5. **Overlays** (`strokes.ts`): near grass is redrawn as thin world-anchored strokes with dew
   drops, occlusion-tested against the scene.

Design notes and the build log are in [DEVLOOP.md](DEVLOOP.md).

## Credits

Character models: [KayKit Adventurers and Skeletons](https://kaylousberg.com) by Kay Lousberg (CC0).
Font: JetBrains Mono (OFL).
