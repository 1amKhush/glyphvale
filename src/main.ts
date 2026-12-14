import * as THREE from 'three';
import { AsciiRenderer } from './ascii';
import { Sfx } from './audio';
import { Dummy } from './dummy';
import { Environment } from './environment';
import { Particles } from './fx';
import { loadFonts } from './glyphs';
import { shared } from './gvMaterial';
import type { Ground } from './character';
import { ARCHER, Enemy, GUARDIAN, WARRIOR, type AttackSpec, type Element, type EnemyEvents, type EnemyKind } from './enemy';
import { clearSave, loadSave, writeSave } from './save';
import { Menu, type Settings } from './menu';
import { Projectiles } from './projectiles';
import { Henge, Quest, RuneStone } from './runes';
import { Hud } from './hud';
import { Player, type PlayerEvents } from './player';
import { Props } from './props';
import { Rain } from './rain';
import { Cave } from './cave';
import { bench } from './bench';
import { FollowCamera } from './camera';
import { AutoQuality } from './quality';
import { GrassStrokes } from './strokes';
import {
  buildWorld, CAVE, caveDepth, FALL_BASE, groundHeight, streamEdgeDistance, surfaceAt, WATER_LEVEL, WORLD_SIZE,
} from './world';

const params = new URLSearchParams(location.search);
const GRASS = Number(params.get('grass') ?? 160_000);
/** Guards stay dead once beaten, so a stone they kept sealed stays open. */
const guard = (k: EnemyKind): EnemyKind => ({ ...k, respawnAfter: null });
/** The guardian's summons: weak, awake at once, and gone for good when broken. */
const SUMMONED: EnemyKind = { ...WARRIOR, hp: 2, respawnAfter: null, wakeRange: 40 };
const chamber = CAVE.nodes[3].p;
/** Where the stone circle stands and the guardian rises. */
const ARENA = { x: -12, z: 2, r: 9 };
/** Roaming skeletons along the path to the pond, past the training dummies. */
const ROAMERS: [number, number][] = [[-6, 19], [1, 17], [-3, 13]];
/** Each rune-stone and the skeletons that keep it sealed. */
const STONE_SITES: { name: string; at?: [number, number]; facing?: number; guards: [EnemyKind, number, number][] }[] = [
  { name: 'the cave', guards: [[guard(WARRIOR), chamber.x - 1.8, chamber.z + 0.5], [guard(WARRIOR), chamber.x + 1.6, chamber.z - 1]] },
  { name: 'the falls', at: [21.5, -14.5], facing: -2.2, guards: [[guard(ARCHER), 23.5, -9], [guard(ARCHER), 9.5, -12.5], [guard(WARRIOR), 18.5, -12]] },
  { name: 'the knoll', at: [-27, 36], facing: 1.2, guards: [[guard(WARRIOR), -24, 33.5], [guard(WARRIOR), -29.5, 39], [guard(ARCHER), -27, 44]] },
];
const START: [number, number] = [-3, 40];
/** Each rune-stone (in STONE_SITES order) grants one infusion. */
const ELEMENTS: Element[] = ['ember', 'frost', 'storm'];
const ELEMENT_COLOR: Record<Element, THREE.Color> = {
  ember: new THREE.Color(3, 1.2, 0.3), frost: new THREE.Color(0.6, 1.8, 3), storm: new THREE.Color(2.4, 2.4, 3.2),
};
const ELEMENT_CSS: Record<Element, string> = { ember: '#ff9a3d', frost: '#8fd8ff', storm: '#e0e4ff' };
const COMBO_DAMAGE = [1, 1, 2];
const HELP = 'WASD move · Shift run · Space dodge · click/J attack · E interact · Q rune · mouse look (click to lock) · T +1h · R rain · V raw · [ ] cells · F hide';

async function main(): Promise<void> {
  const hud = document.getElementById('hud')!;
  hud.textContent = 'loading…';
  let showHud = params.has('debug'); // ?debug (or F) shows the fps / controls readout
  hud.style.display = showHud ? '' : 'none';
  const base = import.meta.env.BASE_URL;
  const [, player] = await Promise.all([loadFonts(), Player.load(`${base}models/rogue_hooded.glb`)]);

  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  document.body.appendChild(renderer.domElement);
  const canvas = renderer.domElement;

  const ascii = new AsciiRenderer(renderer);
  const world = buildWorld(GRASS);
  // Near grass as pen strokes over the glyphs (?nostrokes turns them off for comparison).
  const strokes = new GrassStrokes(world.strokeBlades, world.grassCut);
  if (!params.has('nostrokes')) {
    ascii.overlays.push(strokes);
    ascii.strokeFar = strokes.far;
  }
  const particles = new Particles();
  const dummies = [new Dummy(1.5, 33), new Dummy(4.2, 35.5), new Dummy(3, 30.2)];
  world.scene.add(player.root, particles.mesh, ...dummies.map((d) => d.group));
  const sfx = new Sfx();
  // ?time=17.5 sets the clock (hours), ?rain=0..1 fixes the weather (otherwise it changes by itself).
  const env = new Environment({
    time: Number(params.get('time') ?? 17.5),
    rain: params.has('rain') ? Number(params.get('rain')) : undefined,
  });
  const rain = new Rain();
  world.scene.add(rain.mesh);
  shared.uCave.value.forEach((v, i) => v.set(CAVE.nodes[i].p.x, CAVE.nodes[i].p.y, CAVE.nodes[i].p.z, CAVE.nodes[i].r));
  {
    const c = CAVE.nodes.reduce((a, n) => a.add(n.p), new THREE.Vector3()).divideScalar(CAVE.nodes.length);
    const r = Math.max(...CAVE.nodes.map((n) => n.p.distanceTo(c) + n.r)) + 2;
    shared.uCaveBound.value.set(c.x, c.y, c.z, r);
  }
  const cave = new Cave();
  world.scene.add(cave.group);
  // (rune-stones, guards and the arena are placed once the ground is defined, below)
  const MIST = new THREE.Color(0.7, 0.78, 0.85);
  let mistDebt = 0;
  let statusDebt = 0;
  // A warm lantern on the player: keeps nights readable and gives warm/cool contrast against moonlight.
  const lantern = new THREE.PointLight(new THREE.Color(1, 0.62, 0.32), 0, 10, 2);
  lantern.position.set(0.3, 1.5, 0.3);
  player.root.add(lantern);

  const limit = WORLD_SIZE / 2 - 10;
  const solidExtra: { x: number; z: number; r: number }[] = [];
  const solid = [...world.colliders, ...dummies.map((d) => ({ x: d.position.x, z: d.position.z, r: d.radius }))];
  const ground: Ground = {
    heightAt: groundHeight,
    walkable: (x, z) => Math.abs(x) < limit && Math.abs(z) < limit && groundHeight(x, z) > WATER_LEVEL - 0.2,
    colliders: solid,
  };
  // Saved progress: ?fresh starts over.
  if (params.has('fresh')) clearSave();
  const saved = loadSave();
  const spawn = async (kind: EnemyKind, x: number, z: number) => {
    const e = await Enemy.create(base, kind, x, z, ground);
    world.scene.add(e.root);
    enemies.push(e);
    return e;
  };
  const enemies: Enemy[] = [];
  await Promise.all(ROAMERS.map(([x, z]) => spawn(WARRIOR, x, z)));
  const stones = await Promise.all(STONE_SITES.map(async (site, i) => {
    const spot = site.at
      ? { position: new THREE.Vector3(site.at[0], groundHeight(site.at[0], site.at[1]) - 0.1, site.at[1]), facing: site.facing ?? 0 }
      : cave.runeSpot;
    const stone = new RuneStone(site.name, spot.position, spot.facing);
    world.scene.add(stone.group);
    // A stone woken in a saved game stays awake, and its guards stay broken.
    const awake = saved?.stones[i] ?? false;
    if (awake) stone.awaken();
    const guards = awake ? [] : await Promise.all(site.guards.map(([k, x, z]) => spawn(k, x, z)));
    return { stone, guards };
  }));
  for (const e of saved?.unlocked ?? []) player.unlock(e);
  const quest = new Quest(stones);
  // Dev/test flags: ?awake=N starts with N stones awake, ?god ignores damage (both handy for captures).
  stones.slice(0, Number(params.get('awake') ?? 0)).forEach((o, i) => {
    o.stone.awaken();
    player.unlock(ELEMENTS[i]);
  });
  const henge = new Henge(new THREE.Vector3(ARENA.x, groundHeight(ARENA.x, ARENA.z), ARENA.z), ARENA.r, groundHeight);
  world.scene.add(henge.group);
  solidExtra.push(...henge.colliders, ...stones.map((o) => ({ x: o.stone.position.x, z: o.stone.position.z, r: 0.6 })));
  const guardian = await spawn(GUARDIAN, ARENA.x, ARENA.z);
  const projectiles = new Projectiles();
  world.scene.add(projectiles.group);
  const stats = { start: performance.now(), falls: 0, won: saved?.won ?? false };
  const save = () => writeSave({ stones: quest.objectives.map((o) => o.stone.awakened), unlocked: [...player.unlocked], won: stats.won });
  const [startX, startZ] = (params.get('pos') ?? START.join(',')).split(',').map(Number);
  player.place(startX, startZ, ground);
  const hudBars = new Hud(ascii);
  const menu = new Menu(ascii, {
    hasSave: saved !== null,
    start: () => {
      if (!started) stats.start = performance.now();
      started = true;
      lockPointer();
    },
    newGame: () => {
      clearSave();
      location.reload();
    },
    quitToTitle: () => document.exitPointerLock(),
    settingsChanged: (s) => applySettings(s),
    sound: (kind) => (kind === 'move' ? sfx.tick() : sfx.pickup()),
  });
  let started = false;
  // ?play skips the title (tests and captures).
  if (params.has('play')) menu.screen = 'playing';
  const mouth = CAVE.nodes[0].p;
  const props = new Props([
    // Training ground
    ['crate', -1.5, 33.5], ['urn', -0.5, 31.2], ['urn', 5.8, 32],
    // Along the path, near the skeletons
    ['crate', -7.5, 16], ['urn', 2.8, 20.5], ['urn', 3.4, 21.3],
    // Cave mouth
    ['urn', mouth.x - 2.6, mouth.z + 3.8], ['urn', mouth.x + 2.4, mouth.z + 3.5], ['crate', mouth.x - 3.4, mouth.z + 5.2],
    // Waterfall pool
    ['urn', 19.8, -16.5], ['crate', 10.2, -15.5],
  ], groundHeight);
  world.scene.add(props.group);

  /** Moving bodies block each other; a dodging player slips between enemies. */
  const groundFor = (self: Player | Enemy): Ground => ({
    ...ground,
    colliders: [
      ...solid,
      ...solidExtra,
      ...props.colliders(),
      ...(self !== player && player.alive ? [{ x: player.pos.x, z: player.pos.z, r: 0.35 }] : []),
      ...(self === player && player.state === 'dodge' ? [] : enemies)
        .filter((e) => e !== self && e.active)
        .map((e) => ({ x: e.pos.x, z: e.pos.z, r: e.kind.radius })),
    ],
  });

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 700);
  const resize = () => {
    renderer.setSize(innerWidth, innerHeight);
    ascii.resize();
    camera.aspect = ascii.aspect;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  const applySettings = (s: Settings) => {
    if (s.cell !== ascii.cellCss.w) {
      ascii.cellCss.w = s.cell;
      ascii.cellCss.h = Math.round(s.cell * 1.75);
    }
    resize();
    sfx.setVolume(s.volume / 10);
    hud.style.display = s.showFps || showHud ? '' : 'none';
  };
  applySettings(menu.settings);

  // --- input -----------------------------------------------------------------
  const held = new Set<string>();
  const pressed = new Set<string>(); // edge-triggered, cleared every frame
  addEventListener('keydown', (e) => {
    sfx.start();
    if (e.code === 'Space') e.preventDefault();
    if (!e.repeat && menu.key(e.code)) return;
    if (!menu.open && (e.code === 'Escape' || e.code === 'KeyP')) {
      menu.pause();
      document.exitPointerLock();
      return;
    }
    if (!e.repeat) pressed.add(e.code);
    held.add(e.code);
    if (e.code === 'KeyV') ascii.mode = 1 - ascii.mode;
    if (e.code === 'KeyT') env.advanceHours(1);
    if (e.code === 'KeyR') env.toggleRain();
    if (e.code === 'KeyQ' && player.unlocked.length) {
      player.cycleInfusion();
      sfx.pickup();
    }
    const slot = ['Digit1', 'Digit2', 'Digit3'].indexOf(e.code);
    if (slot >= 0 && !menu.open && player.selectInfusion(ELEMENTS[slot])) sfx.pickup();
    if (e.code === 'KeyH') ascii.hysteresis = ascii.hysteresis > 0 ? 0 : 0.3;
    if (e.code === 'KeyF') hud.style.display = (showHud = !showHud) ? '' : 'none'; // dev toggle; settings → show fps
    if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      ascii.cellCss.w = THREE.MathUtils.clamp(ascii.cellCss.w + (e.code === 'BracketLeft' ? -1 : 1), 5, 14);
      ascii.cellCss.h = Math.round(ascii.cellCss.w * 1.75);
      resize();
    }
  });
  addEventListener('keyup', (e) => held.delete(e.code));
  addEventListener('blur', () => held.clear());

  // ?cam=yaw,pitch,dist gives repeatable views for screenshots and trailer shots.
  const follow = new FollowCamera(camera, (params.get('cam') ?? '0,0.5,10').split(',').map(Number) as [number, number, number]);
  const locked = () => document.pointerLockElement === canvas;
  // Pointer lock can be refused (no user gesture, embedded page); the game still plays with drag-to-look.
  const lockPointer = () => void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
  canvas.addEventListener('pointerdown', (e) => {
    sfx.start();
    if (e.button !== 0 || menu.open) return;
    if (locked()) pressed.add('Attack');
    else lockPointer();
  });
  // Losing the mouse (Esc, alt-tab) pauses the game.
  document.addEventListener('pointerlockchange', () => {
    if (!locked() && !menu.open) menu.pause();
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointermove', (e) => {
    if (!locked() && !e.buttons) return;
    if (menu.open) return;
    follow.turn(e.movementX, e.movementY, menu.settings.sensitivity / 5);
  });
  canvas.addEventListener('wheel', (e) => {
    follow.zoom(e.deltaY);
  }, { passive: true });

  // --- game feel ---------------------------------------------------------------
  let hitstop = 0; // seconds of near-frozen world time
  const v = new THREE.Vector3();
  const SURFACE_COLOR = { grass: new THREE.Color(0.25, 0.4, 0.1), dirt: new THREE.Color(0.45, 0.33, 0.2), stone: new THREE.Color(0.4, 0.4, 0.42) };
  const surfaceKind = (x: number, z: number) => {
    const s = surfaceAt(x, z);
    return s.rock > 0.5 ? 'stone' : s.path > 0.5 ? 'dirt' : 'grass';
  };

  const RAIN_TINT = new THREE.Color(0.75, 0.8, 0.9);
  const CLIPPINGS = new THREE.Color(0.35, 0.6, 0.15);
  const HEAL = new THREE.Color(2.4, 0.5, 0.55);
  const fallDir = new THREE.Vector3();
  const SPARK = new THREE.Color(3, 2.2, 1.2);
  const BONE = new THREE.Color(1.3, 1.25, 1.1);
  const STRAW = new THREE.Color(0.9, 0.7, 0.3);
  const BLOOD = new THREE.Color(2.2, 0.35, 0.15);
  /** Shared hit feedback: sparks, debris, sound, hit-stop and shake. */
  const impact = (at: THREE.Vector3, dir: THREE.Vector3, heavy: boolean, debris: THREE.Color) => {
    particles.emit({
      at: at.clone(), count: heavy ? 26 : 16, color: SPARK,
      speed: [3, 8], dir, spread: 0.55, life: [0.12, 0.3], size: [0.04, 0.08], gravity: 6, drag: 5,
    });
    particles.emit({
      at: at.clone(), count: heavy ? 14 : 8, color: debris,
      speed: [1, 3.5], dir, spread: 0.8, life: [0.5, 1.1], size: [0.04, 0.07], gravity: 7, drag: 2,
    });
    sfx.hit();
    hitstop = Math.max(hitstop, heavy ? 0.11 : 0.065);
    follow.shake(heavy ? 0.55 : 0.32);
  };
  const dust = (at: THREE.Vector3, count: number) => particles.emit({
    at: at.clone().setY(at.y + 0.1), count, color: SURFACE_COLOR[surfaceKind(at.x, at.z)],
    speed: [0.6, 2], dir: new THREE.Vector3(0, 1, 0), spread: 0.9, life: [0.4, 0.9], size: [0.05, 0.1], gravity: 1.5, drag: 3,
  });

  /** The player is struck: sound, blood, hit-stop and shake. Returns whether it landed. */
  const hurtPlayer = (from: THREE.Vector3, damage: number, dir: THREE.Vector3) => {
    if (params.has('god') || !player.takeHit(from, damage)) return false;
    sfx.hurt();
    particles.emit({
      at: player.pos.clone().setY(player.pos.y + 1.1), count: 18, color: BLOOD,
      speed: [2, 5], dir, spread: 0.6, life: [0.2, 0.5], size: [0.04, 0.08], gravity: 8, drag: 3,
    });
    hitstop = Math.max(hitstop, 0.09);
    follow.shake(0.65);
    if (!player.alive) stats.falls++;
    return true;
  };
  /** Expanding shockwave rings from the guardian's slam: they hurt as they pass under you. */
  const waves: { center: THREE.Vector3; radius: number; max: number; hit: boolean }[] = [];
  const RING = new THREE.Color(2.4, 1.3, 0.5);

  /** The active rune's effect on a struck enemy. */
  const infuse = (e: Enemy, at: THREE.Vector3) => {
    const el = player.infusion;
    if (!el) return;
    const color = ELEMENT_COLOR[el];
    particles.emit({
      at: at.clone(), count: 14, color, speed: [1.5, 4], dir: new THREE.Vector3(0, 1, 0), spread: 0.9,
      life: [0.3, 0.7], size: [0.04, 0.08], gravity: el === 'ember' ? -2 : 4, drag: 2,
    });
    if (el === 'ember') e.ignite();
    else if (el === 'frost') e.chill();
    else {
      // Storm arcs to the nearest other enemy within 5 m.
      let next: Enemy | null = null, best = 25;
      for (const o of enemies) {
        const d = o.pos.distanceToSquared(e.pos);
        if (o !== e && o.active && o.state !== 'dormant' && d < best) [next, best] = [o, d];
      }
      if (next) {
        const target = next.pos.clone().setY(next.pos.y + 1.1);
        for (let i = 0; i <= 10; i++) {
          const p = at.clone().lerp(target, i / 10).add(new THREE.Vector3((Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.4));
          particles.emit({ at: p, count: 2, color, speed: [0.2, 0.8], spread: 1, life: [0.12, 0.25], size: [0.04, 0.07], gravity: 0, drag: 4 });
        }
        next.takeHit(e.pos, next.kind.resist.storm, enemyEvents);
        sfx.hit();
      }
    }
  };

  const enemyEvents: EnemyEvents = {
    rise(e) {
      sfx.rattle();
      dust(e.pos, e.kind.name === 'guardian' ? 60 : 18);
      if (e.kind.name === 'guardian') {
        sfx.roar();
        follow.shake(1);
      }
    },
    swing(e, a) {
      if (a.type === 'summon') sfx.roar();
      else if (a.type !== 'ranged') sfx.enemySwing();
      if (e.kind.name === 'guardian' && a.type !== 'summon') follow.shake(0.2);
    },
    strike(e, a: AttackSpec, dir) {
      const toX = player.pos.x - e.pos.x, toZ = player.pos.z - e.pos.z;
      const range = Math.hypot(toX, toZ);
      if (a.type === 'ranged') {
        sfx.shoot();
        const from = e.pos.clone().setY(e.pos.y + 1.25).addScaledVector(dir, 0.6);
        // Aim at where the player's chest is now: moving sideways dodges, as does a well-timed roll.
        projectiles.fire(from, player.pos.clone().setY(player.pos.y + 1.1).sub(from).normalize());
        return;
      }
      if (a.type === 'summon') {
        const count = enemies.filter((o) => o.kind === SUMMONED && o.alive).length;
        for (let i = 0; i < Math.min(2, 4 - count); i++) {
          const ang = Math.random() * Math.PI * 2;
          void spawn(SUMMONED, player.pos.x + Math.cos(ang) * 4.5, player.pos.z + Math.sin(ang) * 4.5);
        }
        return;
      }
      if (a.type === 'slam') {
        const center = e.pos.clone().addScaledVector(dir, 2.4);
        waves.push({ center, radius: 0.5, max: a.reach, hit: false });
        sfx.slam();
        follow.shake(1);
        dust(center, 30);
        return;
      }
      // Melee and spin: an arc (spin: a full circle) around the enemy.
      if (range > a.reach + (e.kind.name === 'guardian' ? 0.4 : 0)) return;
      if ((toX * dir.x + toZ * dir.z) / Math.max(range, 1e-3) < a.arcCos) return;
      hurtPlayer(e.pos, a.damage, dir);
    },
    enraged(e) {
      sfx.roar();
      follow.shake(1);
      hudBars.show('the warden rages', 'it will call the dead to its side', 3, '#ff8a3d');
      particles.emit({
        at: e.pos.clone().setY(e.pos.y + 2), count: 60, color: RING, speed: [3, 8], dir: new THREE.Vector3(0, 1, 0),
        spread: 1, life: [0.5, 1.2], size: [0.06, 0.12], gravity: 4, drag: 1.5,
      });
    },
    died(e) {
      sfx.crumble();
      const big = e.kind.name === 'guardian';
      particles.emit({
        at: e.pos.clone().setY(e.pos.y + (big ? 2 : 1)), count: big ? 120 : 30, color: BONE,
        speed: big ? [3, 9] : [2, 5], dir: new THREE.Vector3(0, 1, 0), spread: 0.85, life: [0.6, 1.6], size: [0.05, 0.12], gravity: 9, drag: 1.5,
      });
      dust(e.pos, big ? 50 : 14);
      hitstop = Math.max(hitstop, big ? 0.6 : 0.14);
      follow.shake(big ? 1 : 0.4);
      if (big) {
        stats.won = true;
        save();
        sfx.victory();
        const secs = Math.round((performance.now() - stats.start) / 1000);
        hudBars.show('the valley rests', `three stones woken · the warden broken · ${Math.floor(secs / 60)}m ${secs % 60}s · fell ${stats.falls} times`, 12);
      }
    },
  };

  const events: PlayerEvents = {
    step(loud) {
      const kind = surfaceKind(player.pos.x, player.pos.z);
      sfx.footstep(kind, loud);
      // A rune in hand marks each footfall: embers rise, frost settles, storm crackles.
      if (player.infusion) {
        const el = player.infusion;
        particles.emit({
          at: player.pos.clone().setY(player.pos.y + 0.08), count: loud >= 1 ? 5 : 3, color: ELEMENT_COLOR[el],
          speed: el === 'storm' ? [0.8, 2] : [0.15, 0.6], dir: new THREE.Vector3(0, el === 'frost' ? 0.2 : 1, 0), spread: el === 'storm' ? 1 : 0.6,
          life: [0.4, 0.9], size: [0.03, 0.06], gravity: el === 'ember' ? -1.2 : el === 'frost' ? 0.4 : 0, drag: 3,
        });
      }
      if (kind !== 'grass' || loud >= 1) {
        particles.emit({
          at: player.pos.clone().setY(player.pos.y + 0.05), count: loud >= 1 ? 4 : 2, color: SURFACE_COLOR[kind],
          speed: [0.4, 1.2], dir: new THREE.Vector3(0, 1, 0), spread: 0.8, life: [0.3, 0.6], size: [0.05, 0.09], gravity: 1.5, drag: 4,
        });
      }
    },
    swing() {
      sfx.swing();
    },
    strike(origin, dir, combo) {
      const heavy = combo === 2;
      const inReach = (point: THREE.Vector3) => {
        const toX = point.x - origin.x, toZ = point.z - origin.z;
        const range = Math.hypot(toX, toZ);
        return range <= 1.9 && (toX * dir.x + toZ * dir.z) / Math.max(range, 1e-3) >= 0.1;
      };
      for (const e of enemies) {
        v.copy(e.pos).setY(e.pos.y + 1.1);
        // Big bodies are hit from further away: reach is measured to their surface.
        const extra = e.kind.radius - 0.4;
        if (!e.active || !inReach(v.clone().addScaledVector(dir, -extra)) || !e.takeHit(player.pos, COMBO_DAMAGE[combo], enemyEvents)) continue;
        impact(v, dir, heavy, BONE);
        infuse(e, v);
      }
      for (const d of dummies) {
        d.hitPoint(v);
        if (!inReach(v)) continue;
        d.hit(dir, 2.5 + combo);
        impact(v, dir, heavy, STRAW);
      }
      if (props.strike(origin, dir, 1.9, particles) > 0) {
        sfx.crack();
        hitstop = Math.max(hitstop, 0.04);
        follow.shake(0.15);
      }
      // Swings mow the grass in front of you.
      if (world.grassCut.cut(player.pos, dir, 1.8)) {
        particles.emit({
          at: player.pos.clone().addScaledVector(dir, 0.9).setY(player.pos.y + 0.4), count: heavy ? 18 : 10, color: CLIPPINGS,
          speed: [1.5, 3.5], dir: dir.clone().setY(0.5).normalize(), spread: 0.9, life: [0.4, 0.9], size: [0.03, 0.06], gravity: 5, drag: 2.5,
        });
      }
    },
    nearestTarget(from) {
      let best: THREE.Vector3 | null = null, bestD = Infinity;
      for (const p of [...enemies.filter((e) => e.active && e.state !== 'dormant').map((e) => e.pos), ...dummies.map((d) => d.position)]) {
        const d = p.distanceToSquared(from);
        if (d < bestD) [best, bestD] = [p, d];
      }
      return best;
    },
    dodge() {
      sfx.dodge();
      const kind = surfaceKind(player.pos.x, player.pos.z);
      particles.emit({
        at: player.pos.clone().setY(player.pos.y + 0.1), count: 8, color: SURFACE_COLOR[kind],
        speed: [0.8, 2.2], dir: new THREE.Vector3(0, 0.6, 0).sub(player.vel.clone().normalize()), spread: 0.7,
        life: [0.3, 0.7], size: [0.05, 0.1], gravity: 2, drag: 4,
      });
    },
  };

  // --- camera ------------------------------------------------------------------
  /** Everything that depends on the view: sky dome, shadow frustum, wind and rain glyph slants, dew. */
  const updateView = () => {
    world.sky.position.copy(camera.position);
    const right = v.setFromMatrixColumn(camera.matrixWorld, 0);
    ascii.lean = right.x * shared.uWind.value.x + right.z * shared.uWind.value.y >= 0 ? 1 : -1;
    world.sun.target.position.copy(player.pos);
    world.sun.position.copy(player.pos).addScaledVector(env.lightDir, 80);
    // Rain glyph: | unless the wind slants the streaks enough on screen.
    const fall = Rain.fallDirection(fallDir, shared.uWind.value);
    const slant = right.dot(fall) / Math.max(1e-3, Math.abs(fall.y));
    ascii.rainSlant = Math.abs(slant) < 0.2 ? 0 : Math.sign(slant);
    strokes.dew = Math.min(1, 0.35 + env.night * 0.55 + shared.uWetness.value * 0.4);
    ascii.rainColor.copy(shared.uSkyHorizon.value).lerp(RAIN_TINT, 0.45).multiplyScalar(1 + env.night * 0.3 + shared.uLightning.value * 2);
  };

  if (params.has('bench')) setTimeout(() => bench(() => ascii.render(world.scene, camera), renderer.getContext()), 3000);

  // Slow GPU: thin the strokes, then coarsen the glyph grid, until frames fit (?noauto disables).
  const coarser = () => {
    if (ascii.cellCss.w >= 11) return;
    ascii.cellCss.w++;
    ascii.cellCss.h = Math.round(ascii.cellCss.w * 1.75);
    resize();
  };
  const quality = new AutoQuality(params.has('noauto') || params.has('bench') ? [] : [
    { name: 'fewer grass strokes', apply: () => (strokes.density = 0.6) },
    { name: 'larger glyphs', apply: coarser },
    { name: 'sparse strokes, no bloom', apply: () => { strokes.density = 0.35; ascii.bloom = 0; } },
    { name: 'larger glyphs', apply: coarser },
    // HiDPI: draw at one device pixel per CSS pixel (softer glyphs, a quarter of the pixels).
    { name: 'pixel ratio 1', apply: () => { if (renderer.getPixelRatio() > 1) { renderer.setPixelRatio(1); resize(); } } },
  ]);

  // --- loop --------------------------------------------------------------------
  const timer = new THREE.Timer();
  const move = new THREE.Vector2();
  let frames = 0, fpsTime = 0, realTime = 0;
  renderer.setAnimationLoop(() => {
    timer.update();
    quality.update(timer.getDelta());
    const dt = Math.min(timer.getDelta(), 1 / 20);
    realTime += dt;
    // Menus freeze play; the valley itself (weather, water, wind) keeps moving behind them.
    const worldDt = menu.open ? 0 : hitstop > 0 ? dt * 0.04 : dt;
    if (!menu.open) hitstop -= dt;

    const fwd = (held.has('KeyW') ? 1 : 0) - (held.has('KeyS') ? 1 : 0);
    const side = (held.has('KeyD') ? 1 : 0) - (held.has('KeyA') ? 1 : 0);
    const yaw = follow.yaw;
    move.set(-Math.sin(yaw) * fwd + Math.cos(yaw) * side, -Math.cos(yaw) * fwd - Math.sin(yaw) * side);
    if (move.lengthSq() > 1) move.normalize();

    shared.uTime.value += menu.open ? dt : worldDt;
    player.update(worldDt, {
      move,
      run: held.has('ShiftLeft'),
      attack: pressed.has('Attack') || pressed.has('KeyJ'),
      dodge: pressed.has('Space'),
    }, groundFor(player), events);
    // Rune-stones: walk up and press E once their guards are broken.
    const near = player.alive ? quest.nearby(player.pos) : null;
    hudBars.promptText = near ? (near.sealed ? '· sealed: its guardians still stand ·' : '[E] awaken the rune-stone') : '';
    if (near && !near.sealed && pressed.has('KeyE')) {
      near.objective.stone.awaken();
      const element = ELEMENTS[quest.objectives.indexOf(near.objective)];
      player.unlock(element);
      sfx.awaken();
      follow.shake(0.3);
      const left = quest.objectives.length - quest.awakened;
      const gift = { ember: 'your blade now burns', frost: 'your blade now chills', storm: 'your blade now carries the storm' }[element];
      hudBars.show(`${element} rune`, `${gift} · 1-3 or Q to change rune · ${left ? `${left} stones still sleep` : 'the stone circle stirs'}`, 5, ELEMENT_CSS[element]);
      save();
    }
    pressed.clear();
    for (const e of enemies) {
      // The attack token: one attacker at a time, but the guardian never waits.
      const mayAttack = e === guardian || !enemies.some((o) => o !== e && o !== guardian && o.state === 'attack');
      e.update(worldDt, player.pos, player.alive, mayAttack, groundFor(e), enemyEvents);
    }
    projectiles.update(worldDt, {
      point: v.copy(player.pos).setY(player.pos.y + 1.1),
      hit: (from) => (player.invulnerable ? false : hurtPlayer(from, 1, player.pos.clone().sub(from).setY(0).normalize())),
    }, groundHeight, particles);
    for (const w of waves) {
      w.radius += worldDt * 12;
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2 + w.radius;
        if (Math.random() < 0.5) continue;
        const x = w.center.x + Math.cos(a) * w.radius, z = w.center.z + Math.sin(a) * w.radius;
        particles.emit({
          at: new THREE.Vector3(x, groundHeight(x, z) + 0.1, z), count: 1, color: RING, speed: [0.5, 1.5], dir: new THREE.Vector3(0, 1, 0),
          spread: 0.4, life: [0.2, 0.4], size: [0.06, 0.1], gravity: 3, drag: 2,
        });
      }
      const d = Math.hypot(player.pos.x - w.center.x, player.pos.z - w.center.z);
      if (!w.hit && Math.abs(d - w.radius) < 0.7) {
        w.hit = true;
        hurtPlayer(w.center, 2, player.pos.clone().sub(w.center).setY(0).normalize());
      }
    }
    waves.splice(0, waves.length, ...waves.filter((w) => w.radius < w.max));
    // The stone circle wakes once all three rune-stones burn; the guardian rises when you enter it.
    const toArena = Math.hypot(player.pos.x - ARENA.x, player.pos.z - ARENA.z);
    if (quest.complete && !stats.won && guardian.state === 'hidden' && toArena < ARENA.r - 1 && player.alive) {
      guardian.emerge(enemyEvents);
      hudBars.boss = guardian;
      hudBars.show('the hollow warden', 'break it', 3, '#e8dcc0');
    }
    henge.setPower(quest.awakened, quest.objectives.length, quest.complete && guardian.alive, shared.uTime.value);
    for (const o of quest.objectives) o.stone.update(shared.uTime.value, worldDt, particles);
    // Infusion visuals: the blade sheds its element; burning and chilled enemies show it.
    hudBars.runes = ELEMENTS.map((e, i) => ({
      key: String(i + 1), name: e, color: ELEMENT_CSS[e], unlocked: player.unlocked.includes(e), active: player.infusion === e,
    }));
    statusDebt += worldDt * 30;
    for (; statusDebt >= 1; statusDebt--) {
      if (player.infusion) {
        particles.emit({
          at: player.bladePosition(new THREE.Vector3()), count: 1, color: ELEMENT_COLOR[player.infusion], speed: [0.1, 0.5],
          dir: new THREE.Vector3(0, 1, 0), spread: 0.8, life: [0.15, 0.35], size: [0.025, 0.045], gravity: player.infusion === 'ember' ? -2 : 0, drag: 3,
        });
      }
      for (const e of enemies) {
        if (!e.alive || (e.burning <= 0 && e.chilled <= 0) || Math.random() > 0.5) continue;
        const el: Element = e.burning > 0 ? 'ember' : 'frost';
        particles.emit({
          at: e.pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.4 + Math.random() * e.kind.height * 0.8, (Math.random() - 0.5) * 0.6)),
          count: 1, color: ELEMENT_COLOR[el], speed: [0.2, 0.8], dir: new THREE.Vector3(0, el === 'ember' ? 1 : -1, 0), spread: 0.6,
          life: [0.3, 0.6], size: [0.03, 0.06], gravity: el === 'ember' ? -2 : 1, drag: 2,
        });
      }
    }
    hudBars.objectiveText = stats.won
      ? 'the valley rests'
      : quest.complete
        ? guardian.state === 'hidden' ? 'all stones burn · go to the stone circle' : 'break the hollow warden'
        : `awaken the rune-stones  ${quest.awakened}/${quest.objectives.length}  · ${quest.objectives.filter((o) => !o.stone.awakened).map((o) => o.stone.name).join(', ')}`;
    if (player.deadFor > 3) player.respawn(START[0], START[1], ground);
    shared.uPlayer.value.copy(player.pos);
    for (const d of dummies) d.update(worldDt);
    particles.update(worldDt);
    world.grassCut.update(worldDt);
    const healed = props.update(worldDt, shared.uTime.value, player.pos);
    if (healed > 0) {
      player.heal(healed);
      sfx.pickup();
      particles.emit({
        at: player.pos.clone().setY(player.pos.y + 1), count: 14, color: HEAL, speed: [0.8, 2], dir: new THREE.Vector3(0, 1, 0),
        spread: 0.9, life: [0.4, 0.8], size: [0.04, 0.07], gravity: -1, drag: 2,
      });
    }
    env.update(dt, world, ascii, lantern, sfx);
    // Underground: the lantern lights up, eyes adapt (exposure), rain is shut out.
    const depth = caveDepth(v.copy(player.pos).setY(player.pos.y + 1));
    lantern.intensity = Math.max(lantern.intensity, depth * 8);
    ascii.exposure *= 1 + depth * 0.25;
    rain.update(worldDt, env.rain * (1 - depth), player.pos, groundHeight, particles);
    sfx.setRain(env.rain * (1 - depth * 0.85));
    cave.setActive(player.pos.distanceTo(CAVE.nodes[0].p));
    cave.update(shared.uTime.value, worldDt, particles);
    // Waterfall spray, and the roar of falling water / babble of the stream by proximity.
    const toFall = player.pos.distanceTo(FALL_BASE.position);
    if (toFall < 50) {
      mistDebt += worldDt * 30;
      for (; mistDebt >= 1; mistDebt--) {
        particles.emit({
          at: FALL_BASE.position.clone().add(v.set((Math.random() - 0.5) * 2, 0.2, (Math.random() - 0.5) * 2)), count: 1, color: MIST,
          speed: [0.5, 2], dir: new THREE.Vector3(0, 1, 0.3), spread: 0.8, life: [0.8, 1.8], size: [0.05, 0.1], gravity: -0.4, drag: 1.5,
        });
      }
    }
    sfx.setWater(Math.max((1 - Math.min(toFall / 40, 1)) ** 2, (1 - Math.min(Math.max(streamEdgeDistance(player.pos.x, player.pos.z), 0) / 10, 1)) * 0.35));
    sfx.setWind((0.5 + 0.5 * Math.sin(realTime * 0.31) * Math.sin(realTime * 0.13 + 1)) * (1 + env.rain * 1.5));

    if (menu.onTitle) {
      // A slow cinematic orbit over the valley behind the title.
      const a = realTime * 0.035;
      camera.position.set(4 + Math.sin(a) * 36, 15, 8 + Math.cos(a) * 36);
      camera.lookAt(2, 3, 2);
      world.sky.position.copy(camera.position);
      follow.snap(); // the follow camera snaps in when play starts
    } else {
      follow.update(dt, realTime, player.pos, player.vel);
      updateView();
    }
    ascii.render(world.scene, camera);
    hudBars.setVisible(!menu.onTitle);
    hudBars.update(camera, player, enemies);
    menu.render();

    frames++;
    fpsTime += dt;
    if (fpsTime >= 0.5) {
      const fps = frames / fpsTime;
      frames = fpsTime = 0;
      const hh = Math.floor(env.time), mm = Math.floor((env.time % 1) * 60);
      const clock = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      hud.textContent = `${fps.toFixed(0)} fps · ${ascii.cols}×${ascii.rows} cells · ${clock} · rain ${env.rain.toFixed(2)}\n${HELP}`;
      document.title = `glyphvale ${fps.toFixed(0)}fps`;
    }
  });
}

/**
 * ?bench: `bench` times fully synchronised frames (CPU submit + GPU, serialised: an upper bound);
 * `benchCpu` times submission alone. In play the two overlap, so a frame costs about the larger of the two.
 */
main().catch((err) => {
  document.body.textContent = String(err);
  throw err;
});
