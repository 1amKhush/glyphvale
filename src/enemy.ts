import * as THREE from 'three';
import { bodyMaterial, glowMaterial, instantiate, loadGltf, moveOnGround, playOnce, turnToward, type Ground, type Look } from './character';
import { MAT } from './gvMaterial';

const deg = THREE.MathUtils.degToRad;

export type AttackType = 'melee' | 'ranged' | 'spin' | 'slam' | 'summon';
export type Element = 'ember' | 'frost' | 'storm';
/** Damage/effect multipliers per element (1 neutral, <1 resists, >1 weak). */
export type Resist = Record<Element, number>;

export interface AttackSpec {
  type: AttackType;
  clip: string;
  timeScale: number;
  /** Clip progress (0..1) of each hit; ranged fires and slam lands at these. */
  hits: number[];
  /** Turn toward the target until this progress: later, the blow is committed and can be dodged. */
  trackUntil: number;
  /** Chosen only when the target is within this distance band. */
  range: [number, number];
  reach: number;
  arcCos: number;
  damage: number;
  cooldown: [number, number];
  /** Step forward into the blow (m/s around the hit). */
  lunge: number;
  /** Earliest phase it is used in (the guardian has two). */
  phase: 1 | 2;
}

export interface EnemyKind {
  name: 'warrior' | 'archer' | 'guardian';
  body: string;
  weapon: string;
  height: number;
  radius: number;
  hp: number;
  /** Damage absorbed before a hit staggers (0: every hit staggers). */
  poise: number;
  wakeRange: number;
  /** Gives up when the target is this far from home. */
  leashRange: number;
  walkSpeed: number;
  /** Preferred distance band to the target: archers back off, warriors close in. */
  keepAt: [number, number];
  clips: { rise: string; idle: string; walk: string; back?: string; hurt: string; death: string; revive?: string; roar?: string };
  /** 'floor': lies dormant in the grass; 'hidden': invisible until emerge() (the boss). */
  start: 'floor' | 'hidden';
  riseTimeScale: number;
  hurt: { duration: number; knockback: number };
  /** Seconds before reassembling; null: stays dead. */
  respawnAfter: number | null;
  attacks: AttackSpec[];
  resist: Resist;
}

const MELEE_1H: AttackSpec = {
  type: 'melee', clip: '1H_Melee_Attack_Chop', timeScale: 0.85, hits: [0.5], trackUntil: 0.3, range: [0, 1.9],
  reach: 2.2, arcCos: Math.cos(deg(65)), damage: 1, cooldown: [0.7, 1.5], lunge: 3, phase: 1,
};

const FLOOR_CLIPS = { rise: 'Skeletons_Awaken_Floor', idle: 'Idle_Combat', hurt: 'Hit_A', death: 'Death_C_Skeletons', revive: 'Death_C_Skeletons_Resurrect' };

export const WARRIOR: EnemyKind = {
  name: 'warrior', body: 'models/skeleton/Skeleton_Warrior.glb', weapon: 'models/skeleton/Skeleton_Blade.gltf',
  height: 1.8, radius: 0.4, hp: 4, poise: 0, wakeRange: 9, leashRange: 20, walkSpeed: 2.3, keepAt: [0, 1.4],
  clips: { ...FLOOR_CLIPS, walk: 'Walking_D_Skeletons' }, start: 'floor', riseTimeScale: 1.3,
  hurt: { duration: 0.45, knockback: 5 }, respawnAfter: 7, attacks: [MELEE_1H],
  resist: { ember: 1, frost: 1, storm: 1 },
};

export const ARCHER: EnemyKind = {
  name: 'archer', body: 'models/skeleton/Skeleton_Minion.glb', weapon: 'models/skeleton/Skeleton_Crossbow.gltf',
  height: 1.7, radius: 0.38, hp: 3, poise: 0, wakeRange: 14, leashRange: 24, walkSpeed: 2.6, keepAt: [6, 11],
  clips: { ...FLOOR_CLIPS, walk: 'Walking_A', back: 'Walking_Backwards' }, start: 'floor', riseTimeScale: 1.3,
  hurt: { duration: 0.45, knockback: 5 }, respawnAfter: 9,
  attacks: [
    { type: 'ranged', clip: '1H_Ranged_Shoot', timeScale: 0.7, hits: [0.45], trackUntil: 0.38, range: [2.5, 16], reach: 0, arcCos: 0,
      damage: 1, cooldown: [1.8, 2.8], lunge: 0, phase: 1 },
    { ...MELEE_1H, range: [0, 1.6], cooldown: [1.2, 2] },
  ],
  resist: { ember: 1.6, frost: 1, storm: 0.6 }, // dry bones burn; a light frame grounds the storm
};

export const GUARDIAN: EnemyKind = {
  name: 'guardian', body: 'models/skeleton/Skeleton_Warrior.glb', weapon: 'models/skeleton/Skeleton_Axe.gltf',
  height: 3.1, radius: 0.85, hp: 45, poise: 7, wakeRange: 0, leashRange: 18, walkSpeed: 2.2, keepAt: [0, 2.4],
  clips: { rise: 'Spawn_Ground_Skeletons', idle: '2H_Melee_Idle', walk: 'Walking_D_Skeletons', hurt: 'Hit_B', death: 'Death_A', roar: 'Taunt' },
  start: 'hidden', riseTimeScale: 1, hurt: { duration: 0.6, knockback: 2 }, respawnAfter: null,
  attacks: [
    { type: 'melee', clip: '2H_Melee_Attack_Chop', timeScale: 0.8, hits: [0.55], trackUntil: 0.35, range: [0, 3.2],
      reach: 3.4, arcCos: Math.cos(deg(55)), damage: 2, cooldown: [1.2, 2.2], lunge: 4, phase: 1 },
    { type: 'spin', clip: '2H_Melee_Attack_Spin', timeScale: 1, hits: [0.35, 0.62], trackUntil: 0.2, range: [0, 3],
      reach: 3.2, arcCos: -1, damage: 1, cooldown: [1.5, 2.5], lunge: 1.5, phase: 1 },
    { type: 'slam', clip: '2H_Melee_Attack_Chop', timeScale: 0.7, hits: [0.55], trackUntil: 0.4, range: [0, 7],
      reach: 9, arcCos: -1, damage: 2, cooldown: [2.5, 3.5], lunge: 0, phase: 2 },
    { type: 'summon', clip: 'Spellcast_Summon', timeScale: 1.6, hits: [0.6], trackUntil: 0.2, range: [0, 30],
      reach: 0, arcCos: 0, damage: 0, cooldown: [9, 12], lunge: 0, phase: 2 },
  ],
  resist: { ember: 0.5, frost: 0.5, storm: 1.6 }, // old iron: shrugs off heat and cold, carries lightning
};

const EYE = {
  dormant: new THREE.Color(0.15, 0.6, 0.55),
  awake: new THREE.Color(0.4, 2.2, 2.0),
  enraged: new THREE.Color(3.0, 1.2, 0.2),
  telegraph: new THREE.Color(3.2, 0.35, 0.1),
  off: new THREE.Color(0, 0, 0),
};
const WHITE = new THREE.Color(1, 1, 1);
const WINDUP_TINT = new THREE.Color(1.7, 0.55, 0.45);
const BURN_TINT = new THREE.Color(1.7, 0.85, 0.4);
const CHILL_TINT = new THREE.Color(0.6, 0.95, 1.7);
const BURN = { seconds: 3, dps: 1 };
const CHILL = { seconds: 3, slow: 0.5 };

export type EnemyState = 'hidden' | 'dormant' | 'rising' | 'idle' | 'chase' | 'attack' | 'roar' | 'hurt' | 'dead' | 'reviving';

export interface EnemyEvents {
  rise(e: Enemy): void;
  swing(e: Enemy, attack: AttackSpec): void;
  /** A hit frame; the listener applies melee/spin/slam damage, fires a ranged shot, or summons. */
  strike(e: Enemy, attack: AttackSpec, dir: THREE.Vector3): void;
  /** The guardian's second phase begins. */
  enraged(e: Enemy): void;
  died(e: Enemy): void;
}

type ClipName = 'rise' | 'idle' | 'walk' | 'back' | 'hurt' | 'death' | 'revive' | 'roar';

export class Enemy {
  readonly root = new THREE.Group();
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly look: Look = { flash: { value: 0 }, tint: { value: new THREE.Color(1, 1, 1) } };
  readonly eye = { value: EYE.dormant.clone() };
  facing = Math.random() * Math.PI * 2;
  state: EnemyState = 'dormant';
  hp: number;
  phase: 1 | 2 = 1;

  private readonly home = new THREE.Vector3();
  private readonly mixer: THREE.AnimationMixer;
  private readonly clips: Partial<Record<ClipName, THREE.AnimationAction>> = {};
  private readonly attackActions = new Map<AttackSpec, THREE.AnimationAction>();
  private attack: AttackSpec | null = null;
  private hitIndex = 0;
  private current: THREE.AnimationAction | null = null;
  private stateTime = 0;
  private cooldown = 0;
  private poiseDamage = 0;
  /** Telegraph heat this frame (0..1); the tint is rebuilt from it and the statuses every frame. */
  private heat = 0;
  /** Seconds of burning / chill left. */
  burning = 0;
  chilled = 0;
  private burnTick = 0;

  static async create(base: string, kind: EnemyKind, x: number, z: number, ground: Ground): Promise<Enemy> {
    const [body, weapon] = await Promise.all([loadGltf(base + kind.body), loadGltf(base + kind.weapon)]);
    return new Enemy(kind, body, weapon, x, z, ground);
  }

  private constructor(
    readonly kind: EnemyKind,
    body: Awaited<ReturnType<typeof loadGltf>>,
    weapon: Awaited<ReturnType<typeof loadGltf>>,
    x: number, z: number, ground: Ground,
  ) {
    this.hp = kind.hp;
    const bone = bodyMaterialCache(this.look);
    const eyes = glowMaterial(this.eye);
    const rig = instantiate(body, kind.height, (mesh) => (mesh.name.endsWith('_Eyes') ? eyes : bone(mesh)));
    const held = weapon.scene.clone();
    held.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.material = bone(o);
        o.castShadow = true;
      }
    });
    // GLTFLoader strips '.' from node names (it is reserved in track paths): handslot.r → handslotr.
    const hand = rig.model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName('handslot.r'));
    if (!hand) throw new Error('Enemy: hand bone missing');
    hand.add(held);
    this.root.add(rig.model);
    this.mixer = rig.mixer;

    const once: ClipName[] = ['rise', 'hurt', 'death', 'revive', 'roar'];
    for (const [name, clip] of Object.entries(kind.clips) as [ClipName, string][]) {
      const action = rig.action(clip);
      this.clips[name] = once.includes(name) ? playOnce(action) : action;
    }
    for (const a of kind.attacks) this.attackActions.set(a, playOnce(rig.action(a.clip)));

    this.home.set(x, ground.heightAt(x, z), z);
    this.pos.copy(this.home);
    if (kind.start === 'hidden') {
      this.enter('hidden');
      this.root.visible = false;
    } else {
      this.sleep();
    }
  }

  /** Awake, alive and solid: can be hit, blocks movement, and holds the area's seal. */
  get active(): boolean {
    return this.state !== 'dead' && this.state !== 'reviving' && this.state !== 'hidden';
  }

  get alive(): boolean {
    return this.state !== 'dead' && this.state !== 'hidden';
  }

  /** Back to the dormant pose at home. */
  sleep(): void {
    this.enter('dormant');
    this.hp = this.kind.hp;
    this.pos.copy(this.home);
    this.eye.value.copy(EYE.dormant);
    this.play('rise', 0, 1);
    this.clips.rise!.paused = true;
    this.mixer.update(0);
  }

  /** Hidden enemies (the guardian) burst out of the ground. */
  emerge(events: EnemyEvents): void {
    if (this.state !== 'hidden') return;
    this.root.visible = true;
    this.enter('rising');
    this.eye.value.copy(EYE.awake);
    this.play('rise', 0, this.kind.riseTimeScale);
    events.rise(this);
  }

  /** Rune infusions: burning ticks damage, chill halves speed; both scaled by resistance. */
  ignite(): void {
    this.burning = BURN.seconds * this.kind.resist.ember;
  }

  chill(): void {
    this.chilled = CHILL.seconds * this.kind.resist.frost;
  }

  /** Applies damage; handles death and the guardian's phase change. Returns true if that consumed the hit. */
  private damage(amount: number, from: THREE.Vector3, events: EnemyEvents): boolean {
    this.hp -= amount;
    this.look.flash.value = Math.max(this.look.flash.value, 0.6);
    if (this.hp <= 0) {
      this.enter('dead');
      this.burning = this.chilled = 0;
      this.vel.set(this.pos.x - from.x, 0, this.pos.z - from.z).normalize().multiplyScalar(this.kind.hurt.knockback);
      this.eye.value.copy(EYE.off);
      this.play('death', 0.08, 1);
      events.died(this);
      return true;
    }
    if (this.kind.name === 'guardian' && this.phase === 1 && this.hp <= this.kind.hp / 2) {
      this.phase = 2;
      this.enter('roar');
      this.play('roar', 0.1, 0.8);
      events.enraged(this);
      return true;
    }
    return false;
  }

  /** Returns true if the blow landed. */
  takeHit(from: THREE.Vector3, damage: number, events: EnemyEvents): boolean {
    if (!this.active || this.state === 'rising') return false;
    this.look.flash.value = 1;
    const away = new THREE.Vector3(this.pos.x - from.x, 0, this.pos.z - from.z).normalize();
    if (this.damage(damage, from, events)) return true;
    // Poise: light enemies stagger on every hit (wind-ups can be punished); the guardian shrugs some off.
    this.poiseDamage += damage;
    if (this.poiseDamage > this.kind.poise) {
      this.poiseDamage = 0;
      this.enter('hurt');
      this.vel.copy(away).multiplyScalar(this.kind.hurt.knockback);
      this.eye.value.copy(this.phase === 2 ? EYE.enraged : EYE.awake);
      this.facing = Math.atan2(-away.x, -away.z);
      this.play('hurt', 0.05, this.clips.hurt!.getClip().duration / this.kind.hurt.duration);
    }
    return true;
  }

  /** `mayAttack` is the group's attack token: only one enemy attacks at a time. */
  update(dt: number, target: THREE.Vector3, targetAlive: boolean, mayAttack: boolean, ground: Ground, events: EnemyEvents): void {
    const K = this.kind;
    // Chill slows everything the enemy does: walking, attacking, recovering.
    if (this.chilled > 0) {
      this.chilled -= dt;
      dt *= CHILL.slow;
    }
    if (this.burning > 0 && this.alive) {
      this.burning -= dt;
      this.burnTick -= dt;
      if (this.burnTick <= 0) {
        this.burnTick = 1 / BURN.dps;
        this.damage(1, this.pos, events);
      }
    }
    this.heat = 0;
    const speedUp = this.phase === 2 ? 1.3 : 1;
    this.stateTime += dt;
    this.cooldown -= dt;
    this.look.flash.value = Math.max(0, this.look.flash.value - dt * 6);
    const toX = target.x - this.pos.x, toZ = target.z - this.pos.z;
    const dist = Math.hypot(toX, toZ);
    const towardTarget = Math.atan2(toX, toZ);
    const k = 1 - Math.exp(-8 * dt);

    switch (this.state) {
      case 'hidden':
        return;
      case 'dormant':
        if (targetAlive && dist < K.wakeRange) {
          this.enter('rising');
          this.clips.rise!.paused = false;
          this.clips.rise!.setEffectiveTimeScale(K.riseTimeScale);
          events.rise(this);
        }
        break;
      case 'rising':
        this.eye.value.lerpColors(EYE.dormant, EYE.awake, Math.min(1, this.stateTime));
        this.facing = turnToward(this.facing, towardTarget, 2, dt);
        if (!this.clips.rise!.isRunning()) this.toChase();
        break;
      case 'roar':
        this.vel.multiplyScalar(Math.exp(-8 * dt));
        this.eye.value.lerpColors(EYE.awake, EYE.enraged, Math.min(1, this.stateTime));
        if (!this.clips.roar!.isRunning()) this.toChase();
        break;
      case 'idle':
      case 'chase': {
        const engaged = targetAlive && Math.hypot(target.x - this.home.x, target.z - this.home.z) < K.leashRange;
        let want = new THREE.Vector3();
        let gait: 'idle' | 'walk' | 'back' = 'idle';
        if (engaged) {
          this.facing = turnToward(this.facing, towardTarget, 6, dt);
          const dir = new THREE.Vector3(toX / Math.max(dist, 1e-3), 0, toZ / Math.max(dist, 1e-3));
          if (dist > K.keepAt[1]) {
            want = dir.multiplyScalar(K.walkSpeed * speedUp);
            gait = 'walk';
          } else if (dist < K.keepAt[0]) {
            want = dir.multiplyScalar(-K.walkSpeed * 0.7);
            gait = this.clips.back ? 'back' : 'walk';
          }
        } else {
          const gx = this.home.x - this.pos.x, gz = this.home.z - this.pos.z;
          const gd = Math.hypot(gx, gz);
          if (gd > 0.3) {
            want.set(gx / gd, 0, gz / gd).multiplyScalar(K.walkSpeed);
            this.facing = turnToward(this.facing, Math.atan2(gx, gz), 6, dt);
            gait = 'walk';
          }
        }
        this.vel.lerp(want, k);
        this.setLocomotion(gait);
        const facingErr = Math.abs(Math.atan2(Math.sin(towardTarget - this.facing), Math.cos(towardTarget - this.facing)));
        if (engaged && mayAttack && this.cooldown <= 0 && facingErr < 0.6) {
          const options = K.attacks.filter((a) => a.phase <= this.phase && dist >= a.range[0] && dist <= a.range[1]);
          if (options.length) this.startAttack(options[Math.floor(Math.random() * options.length)], events);
        }
        break;
      }
      case 'attack': {
        const a = this.attack!;
        const action = this.attackActions.get(a)!;
        const p = action.time / action.getClip().duration;
        if (p < a.trackUntil) this.facing = turnToward(this.facing, towardTarget, 5, dt);
        // Telegraph: eyes and body heat up to the next hit frame, then cool off.
        const next = a.hits[Math.min(this.hitIndex, a.hits.length - 1)];
        const heat = this.hitIndex < a.hits.length ? (p / next) ** 2 : Math.max(0, 1 - (p - a.hits[a.hits.length - 1]) * 4);
        this.eye.value.lerpColors(this.phase === 2 ? EYE.enraged : EYE.awake, EYE.telegraph, Math.min(1, heat));
        this.heat = Math.min(1, heat);
        const fwd = new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing));
        const nearHit = a.hits.some((h) => p > h - 0.1 && p < h + 0.05);
        this.vel.copy(fwd).multiplyScalar(nearHit ? a.lunge : 0);
        if (this.hitIndex < a.hits.length && p >= a.hits[this.hitIndex]) {
          this.hitIndex++;
          events.strike(this, a, fwd);
        }
        if (!action.isRunning()) this.toChase();
        break;
      }
      case 'hurt':
        this.vel.multiplyScalar(Math.exp(-8 * dt));
        if (this.stateTime >= K.hurt.duration) {
          this.cooldown = Math.min(this.cooldown, 0.35); // retaliate quickly
          this.toChase();
        }
        break;
      case 'dead':
        this.vel.multiplyScalar(Math.exp(-6 * dt));
        if (K.respawnAfter !== null && this.stateTime >= K.respawnAfter) {
          this.enter('reviving');
          this.hp = K.hp;
          this.play('revive', 0.1, 1);
          events.rise(this);
        }
        break;
      case 'reviving':
        this.eye.value.lerpColors(EYE.off, EYE.awake, Math.min(1, this.stateTime / 2));
        if (!this.clips.revive!.isRunning()) this.toChase();
        break;
    }

    if (!moveOnGround(this.pos, this.vel, dt, K.radius, ground)) this.vel.set(0, 0, 0);
    this.root.position.copy(this.pos);
    this.root.rotation.y = this.facing;
    this.mixer.update(dt * (this.state === 'attack' ? speedUp : 1));
    // Tint, rebuilt every frame: telegraph heat, then status colours.
    const tint = this.look.tint.value.lerpColors(WHITE, WINDUP_TINT, this.heat);
    if (this.burning > 0) tint.multiply(BURN_TINT).multiplyScalar(0.85 + 0.15 * Math.sin(this.stateTime * 23));
    if (this.chilled > 0) tint.multiply(CHILL_TINT);
  }

  private enter(state: EnemyState): void {
    this.state = state;
    this.stateTime = 0;
  }

  private toChase(): void {
    this.enter('chase');
    this.eye.value.copy(this.phase === 2 ? EYE.enraged : EYE.awake);
    this.setLocomotion('idle', true);
  }

  private startAttack(a: AttackSpec, events: EnemyEvents): void {
    this.enter('attack');
    this.attack = a;
    this.hitIndex = 0;
    this.vel.set(0, 0, 0);
    this.cooldown = a.cooldown[0] + Math.random() * (a.cooldown[1] - a.cooldown[0]);
    const action = this.attackActions.get(a)!;
    if (this.current && this.current !== action) this.current.fadeOut(0.12);
    action.reset().setEffectiveTimeScale(a.timeScale).setEffectiveWeight(1).fadeIn(0.12).play();
    this.current = action;
    events.swing(this, a);
  }

  private setLocomotion(which: 'idle' | 'walk' | 'back', force = false): void {
    if (force || this.current !== this.clips[which]) this.play(which, 0.25, 1);
  }

  private play(name: ClipName, fade: number, timeScale: number): void {
    const next = this.clips[name]!;
    if (this.current && this.current !== next) this.current.fadeOut(fade);
    next.reset().setEffectiveTimeScale(timeScale).setEffectiveWeight(1).play();
    if (fade > 0) next.fadeIn(fade);
    this.current = next;
  }
}

/** One converted material per source material per enemy, all sharing that enemy's Look. */
function bodyMaterialCache(look: Look): (mesh: THREE.Mesh) => THREE.Material {
  const converted = new Map<THREE.Material, THREE.Material>();
  return (mesh) => {
    const src = mesh.material as THREE.MeshStandardMaterial;
    if (!converted.has(src)) converted.set(src, bodyMaterial(src, MAT.enemy, look));
    return converted.get(src)!;
  };
}
