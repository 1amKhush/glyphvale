# glyphvale dev loop

Process: pick the next batch, list its tasks, build them, verify in headless Chrome
(screenshots, console, `?bench`), mark the batch done, then move to the next batch.
Stop when every criterion below is met, or when a decision needs the user.

## Production bar ("ansenjeo level", scaled to one small world)

These criteria come from the systems shown in @ansenjeo's dev logs, as summarised in the user's notes.

| Area | Done when |
|---|---|
| Rendering | 3D scene drawn as glyphs, with per-material glyph sets, no shimmer, and 60 fps on Intel UHD (frame ≤ 16.6 ms) |
| Vegetation | Grass and trees move in the wind and react to the player |
| Water | Pond, river and waterfall all animate; clouds and sky reflect in the water; spray and foam |
| Weather and light | Day/night cycle, rain, lightning |
| Destructibles | Breakable props that scatter debris, and grass you can cut |
| Combat | Combo, dodge, readable enemy telegraphs, at least 2 enemy types, a multi-phase boss |
| Progression | Runes that change your weapon (elemental damage, resistances) |
| Dungeon | A walk-in cave with torches and enemies |
| Game loop | Title screen, objective, win screen, death and respawn, saved progress |
| Polish | HUD, sound for every action, pause and settings, no console errors |

## Batches

- [x] 0. ASCII renderer, world, character, combat, skeletons, time of day, rain
- [x] A. World completion: scarp cliff, stream, waterfall (spray, roar), walk-in cave (torches, darkness, rune-stone, skeletons), slope limit
- [x] B. Water and props: sky and cloud reflections in water, breakable props (crates, urns), cuttable grass, vegetation polish
- [x] C. Game loop: three rune-stones objective, skeleton archer, guardian boss (two phases), win screen
- [x] D. Progression: rune weapon infusions (fire, frost) with enemy resistances, saved progress
- [x] E. Production polish: title screen, pause and settings menu (cell size, volume), objective HUD, performance pass, bug sweep
- [x] F. Look-dev pass against the reference clip (references/: 37 s reel, 720×1280): black background and contrast, finer cells, procedural stroke grass, bloom, dew sparkles, longer glyph sets
- [x] G. Easy setup and play: README (quick start, controls, flags), Node version pin, one-command start that opens the browser, verification tools (screenshot, bench, soak) checked in as npm scripts, clean `npm ci && npm run build`
- [x] H. Optimisation: smaller download (meshopt or Draco models, code-split three), adaptive quality (auto cell size or stroke density when frames run long), split `main.ts`
- [x] I. Look polish 2: rune hotbar, rune footfall trails, foliage hue and texture variety, bloom soft cap, rain and puddle grade

## Log

### Batch A (done 2026-12-14)
- Added a 9 m scarp across the north of the valley with a plateau above. The stream runs off the plateau and over the cliff as a waterfall (falling-glyph material), into a plunge pool and down to the pond. Spray particles and a roar that rises as you get closer.
- The walk-in cave is a rock tube cut into the cliff. Sky light fades with depth (`gvCaveAO` in every material), fog darkens instead of glowing, four flickering torches throw off embers, and the lantern lights up underground. The chamber holds a glowing rune-stone and two dormant skeletons. The camera stays inside the tunnel.
- Slope limit: cliffs and cave walls now block movement.
- Performance: grass is now 36 frustum-culled tiles, and torch lights only exist within 35–40 m of the cave. `?bench` now also reports CPU submit time (`benchCpu`). Measured at 1080p on Intel UHD: 13.3 ms synchronised, of which about 3 ms is CPU.

### Batch B (done 2026-12-14)
- `gvSky()` is now one shared shader function: the sky dome, pond, river and puddles all use it, so water reflects the real sky (sunset colours, drifting clouds, stars) through rippled normals with Schlick fresnel.
- Props: 11 crates and urns that splinter into debris with a crack sound, a little hit-stop and shake. Urns drop a heart half the time (+1 HP, chime). Broken props respawn after 60 s once you are 25 m away.
- Cuttable grass: a 256² cut map that swings paint and the grass and flower vertex shaders read. Clippings fly. It regrows in about a minute.
- Flowers: 70 clusters of coloured heads using their own `flower` glyph material, which wins its cell from a single texel. They sway with the grass.
- Checks: logs confirmed shatter, cut and heal. Frame cost 12.3–12.8 ms synchronised.

### Batch C (done 2026-12-14)
- Enemies are now data-driven kinds (`EnemyKind` and `AttackSpec`): **warrior**, **archer** (Skeleton Minion with a crossbow; keeps 6–11 m away, backs off, fires dodgeable glowing bolts) and **guardian** (3.1 m warrior with an axe). Attack types: melee, multi-hit spin, ranged, shockwave slam, summon. The guardian has poise, and phase 2 at half HP (roar, faster, slam rings, summons up to 4 dead).
- Quest: three rune-stones (cave chamber, the falls, the knoll), each sealed while its guards stand (guards don't revive). Press `E` to awaken. Objective line and prompts in the grid-snapped HUD. The stone circle (9 monoliths) lights a third per stone. With all three awake, entering the circle makes the warden emerge. Victory card shows time and falls.
- New sounds: roar, slam, crossbow, awakening shimmer, victory chord. Dev flags `?awake=N` and `?god`.
- Checks: the sealed prompt shows with guards alive. A scripted boss fight reached phase 2 and the victory card. Rebalanced afterwards (HP 30→45, poise 4→7) because it went down in 25 s.

### Batch D (done 2026-12-14)
- Each awakened stone grants an infusion (cave: ember, falls: frost, knoll: storm). `Q` cycles through them. Ember burns for 1 dmg/s over 3 s with an orange flicker and embers. Frost slows the enemy's whole clock to half for 3 s, tinted blue. Storm chains to the nearest enemy within 5 m.
- Resistances per kind: archers take ember ×1.6 and storm ×0.6; the warden takes ember and frost ×0.5 and storm ×1.6. Enemy tint is now rebuilt every frame from telegraph heat and statuses, so they no longer accumulate.
- The blade sheds element particles, and the HUD shows `rune <element>` beside HP.
- Saves go to localStorage key `glyphvale.save.v1` (stones, unlocks, won) on every awakening and on victory. Woken stones load awake with no guards. `?fresh` resets.
- Checks: burning visible on struck skeletons. The boss round trip wrote the save, and a reload without flags restored the storm rune and "the valley rests".

### Batch E (done 2026-12-14)
- Title screen: "GLYPHVALE" in figlet-style glyph art over a slow orbit of the live valley. Options: continue/begin, new game, settings.
- Pause menu (Esc, P, or losing the mouse lock) with resume, settings and quit to title. Gameplay freezes while the valley keeps moving.
- Settings saved to `glyphvale.settings.v1`: glyph size 6–12, volume, mouse sensitivity, show fps. The debug readout is hidden by default (`?debug` or F shows it). `?play` skips the title.
- Hardening: a refused pointer lock is caught (the game falls back to drag-to-look). Fixed a TDZ crash when settings were applied before `showHud` existed, and a redundant `toNonIndexed` on the cave lintel.
- Soak tests: 90 s of random input in the meadow without god mode (deaths and respawns) and 60 s of random input in the boss fight. No console errors, 59–60 fps.
- Benchmark (heaviest scene, boss arena): 16.05 ms synchronised with 4.27 ms CPU, so about 12 ms per overlapped frame.
- Load size: model files stripped to the clips the code uses (rogue 9/76, skeletons 18/95) with a one-off glTF-Transform script outside the repo. The build went from 14 MB to 11 MB. The rest is mesh data; meshopt compression would need a decoder in the loader.
- Follow-up idea: `main.ts` (about 730 lines) should be split into combat-feedback and camera modules before it grows further.

### Batch F (done 2026-12-14)
- **Stroke grass** (`strokes.ts`): every meadow blade is drawn again on top of the glyphs as a thin anti-aliased line at screen resolution, an instanced quad per blade. Each one is world-anchored, bends with the same wind, player push and cut map as the 3D blade, and has a lean of its own. Occlusion uses the scene's view-distance buffer, and colour comes from the lit glyph cell at its root, so the lantern, fire and night all reach it. Density thins as (near/d)², and the stroke length is capped at two cell heights. Near grass cells now draw only their dark ground, and grass glyphs return after about 24–34 m (`AsciiRenderer.strokeFar`). `?nostrokes` compares.
- **Dew**: 12 % of stroke blades carry a twinkling star or ring at the tip, cool white tinted by the local light. It is strongest at night and after rain.
- **Fine character glyphs**: hero and enemy cells split into 2×2 half-size glyphs, each picked from its own quarter of the scene texels (second atlas at half cell size). Characters now show about 4× the detail, like the reference. A cool rim light (stronger at night) gives the silhouette form.
- **Bloom**: the grid pass writes an HDR bright-pass (third MRT output, which also carries mean view distance). A separable 9-tap blur runs at grid resolution and is added bilinear in the composite. Only emitters (FX) glow fully, lit surfaces glow at 0.35 and characters never, so a lantern-lit cloak does not smear.
- **Grade**: cell backgrounds are near-black for grass, dirt, stone, foliage, water and characters. Far grass glyphs are sparse ticks. Night exposure is down from 2.2 to 1.85.
- **Ramps**: `RAMP_LEN` is now 16. Canopies use a long alphanumeric ramp (they read as blocks of type), and stone, hero and enemy ramps are longer too. Hero silhouette lines are off. Default glyph size is 7 (was 8) and the default camera is higher (pitch 0.5, distance 10).
- Canopy between the camera and the player is cut away (dithered), so trees never wall off the view.
- Checks at 1080p on Intel ADL GT2 (`?bench`): 13.65 ms synchronised with 3.7 ms CPU (12.9 ms with `?nostrokes`). A 40 s random-input soak ran at 60.4 fps, worst frame 37 ms, no errors. `npm run build` is clean (bundle-size warning only).

### Batch G (done 2026-12-14)
- `README.md`: quick start (`npm install && npm start`), controls, URL flags, scripts, how the renderer works, credits.
- `.nvmrc` (22) and `engines: node >=20.19` (Vite 8's floor). `npm start` opens the browser.
- `tools/check.mjs`, with no extra dependencies: it starts its own Vite server, drives headless Chrome over the DevTools protocol and exits non-zero on page errors. npm scripts: `npm run shot`, `npm run bench`, `npm run soak`, and `npm run check` (typecheck plus a 20 s soak). Screenshots go to `shots/`, which git ignores.
- Checked in a clean copy: `npm ci && npm run build` passes.

### Batch H (done 2026-12-14)
- Download: `tools/prune-glb.mjs` rewrites a GLB keeping only referenced bytes, splitting the exporter's single packed animation buffer view per accessor. Batch E had removed the clips from the JSON but left their keyframes in the binary. The models went from 9.6 MB to 3.4 MB (rogue 2.4 MB → 0.68 MB, skeletons 3.4 MB → 1.3 MB each), with the same 9 and 18 clips. Re-run it after re-exporting a model; `--keep=A,B` also trims clips.
- `vite.config.ts`: `base: './'` so `dist/` works from any subpath (checked with `vite preview`). three.js gets its own long-cached chunk: the game chunk is 117 kB (43 kB gzipped) and three.js 660 kB (165 kB gzipped).
- Adaptive quality (`quality.ts`): when the average frame is over 22 ms for 3 s, it steps down: fewer strokes, then larger glyphs, then sparse strokes and no bloom, then larger glyphs again, then pixel ratio 1 on HiDPI. A step happens at most every 3 s, is never undone and is logged to the console. `?noauto` disables it. Checked at 4K headless, where steps 1–3 fired as designed.
- `main.ts` split: `FollowCamera` (`camera.ts`: orbit, cave pull-in, shake) and `bench.ts`. `main.ts` went from 760 to 710 lines.
- Checks: 20 s soak at 60.5 fps with no errors; 1080p bench 14.2 ms synchronised.

### Batch I (done 2026-12-14)
- Rune hotbar beside HP: `runes [1 ember] 2 frost 3 ·····`. The rune in hand is shown in its colour, found runes are dim and sleeping ones are dots. Keys 1–3 pick a rune directly (pressing the active one puts it away), and Q still cycles. The title help, stone message and README are updated.
- Rune footfalls: with a rune in hand, each step leaves element sparks (embers rise, frost settles, storm crackles outward), lit by the bloom.
- Canopies: each tree gets its own hue (deep green to cold blue-grey). A finer world-anchored variant (4 per m) means close canopies read as varied type instead of runs of one letter.
- Bloom is soft-capped (`g / (1 + 1.5·max(g))`): the stone-circle monoliths halo without washing out their glyphs.
- Rain and wet ground: rain cell background drops from 0.3 to 0.06 (no more grey bars), puddle sky reflection from 0.35 to 0.2, water background to 0.05, FX background to 0.05 (bloom does the glow).
- `tools/check.mjs` waits for Chrome to exit before removing its profile (fixes an intermittent ENOTEMPTY).
- Checks: `npm run check` gave 60.6 fps with no errors. 1080p bench: meadow 14.2 ms, boss arena 13.5 ms synchronised.
