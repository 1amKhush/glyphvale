import * as THREE from 'three';
import { bodyMaterial, instantiate, loadGltf, moveOnGround, playOnce, turnToward, type Ground, type Look } from './character';
import type { Element } from './enemy';
import { MAT } from './gvMaterial';

const CLIP = { idle: 'Idle', walk: 'Walking_A', run: 'Running_A', dodge: 'Dodge_Forward', hurt: 'Hit_A', death: 'Death_A' };
const COMBO = ['1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Slice_Horizontal', '1H_Melee_Attack_Chop'];
/** Attachments the rogue model carries that this character does not use. */
const HIDDEN = ['Knife_Offhand', '1H_Crossbow', '2H_Crossbow', 'Throwable'];

export const WALK = 4.2;
export const RUN = 7.5;
export const MAX_HP = 6;
const HEIGHT = 1.75;
const RADIUS = 0.35;
const DODGE = { duration: 0.45, speed: 11, iFrames: [0.04, 0.32] };
const ATTACK = { timeScale: 1.45, hitAt: [0.36, 0.36, 0.42], chainFrom: 0.45, exitAt: 0.85, lunge: 4.5 };
const HURT = { duration: 0.4, knockback: 6, grace: 0.7 };
/** Aim assist: snap an attack toward a target within this range and half-angle. */
const AIM = { range: 3.5, cos: Math.cos(THREE.MathUtils.degToRad(70)) };

export interface PlayerInput {
  /** World-space XZ direction, length ≤ 1. */
  move: THREE.Vector2;
  run: boolean;
  attack: boolean;
  dodge: boolean;
}

export interface PlayerEvents {
  step(loud: number): void;
  swing(combo: number): void;
  strike(origin: THREE.Vector3, dir: THREE.Vector3, combo: number): void;
  dodge(): void;
  /** Nearest attackable target position, for aim assist. */
  nearestTarget(from: THREE.Vector3): THREE.Vector3 | null;
}

type State = 'move' | 'dodge' | 'attack' | 'hurt' | 'dead';

/** A one-shot clip layered over locomotion; its weight ramps toward `target`. */
interface Layer { action: THREE.AnimationAction; weight: number; target: number; rate: number }

export class Player {
  readonly root = new THREE.Group();
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly look: Look = { flash: { value: 0 }, tint: { value: new THREE.Color(1, 1, 1) } };
  facing = Math.PI;
  state: State = 'move';
  hp = MAX_HP;
  /** Rune infusions earned from awakened stones; the active one empowers every hit. */
  readonly unlocked: Element[] = [];
  infusion: Element | null = null;
  /** The knife, for blade glow effects. */
  private readonly blade: THREE.Object3D;

  private readonly mixer: THREE.AnimationMixer;
  private readonly loco: { idle: THREE.AnimationAction; walk: THREE.AnimationAction; run: THREE.AnimationAction };
  private readonly dodgeAction: THREE.AnimationAction;
  private readonly hurtAction: THREE.AnimationAction;
  private readonly deathAction: THREE.AnimationAction;
  private readonly attacks: THREE.AnimationAction[];
  private layers: Layer[] = [];
  private stateTime = 0;
  private grace = 0;
  private combo = 0;
  private queued = false;
  private struck = false;
  private readonly dodgeDir = new THREE.Vector3();
  private lastStep = 0;

  static async load(url: string): Promise<Player> {
    return new Player(await loadGltf(url));
  }

  private constructor(gltf: Awaited<ReturnType<typeof loadGltf>>) {
    const converted = new Map<THREE.Material, THREE.Material>();
    const rig = instantiate(gltf, HEIGHT, (mesh) => {
      if (HIDDEN.includes(mesh.name)) return null;
      const src = mesh.material as THREE.MeshStandardMaterial;
      if (!converted.has(src)) converted.set(src, bodyMaterial(src, MAT.hero, this.look));
      return converted.get(src)!;
    });
    this.root.add(rig.model);
    this.blade = rig.model.getObjectByName('Knife') ?? rig.model;
    this.mixer = rig.mixer;
    this.loco = { idle: rig.action(CLIP.idle), walk: rig.action(CLIP.walk), run: rig.action(CLIP.run) };
    for (const a of Object.values(this.loco)) a.play().setEffectiveWeight(0);
    this.dodgeAction = playOnce(rig.action(CLIP.dodge));
    this.hurtAction = playOnce(rig.action(CLIP.hurt));
    this.deathAction = playOnce(rig.action(CLIP.death));
    this.attacks = COMBO.map((n) => playOnce(rig.action(n)));
  }

  get alive(): boolean {
    return this.state !== 'dead';
  }

  get invulnerable(): boolean {
    const dodging = this.state === 'dodge' && this.stateTime >= DODGE.iFrames[0] && this.stateTime <= DODGE.iFrames[1];
    return dodging || this.grace > 0 || this.state === 'dead';
  }

  /** Seconds spent dead; main decides when to respawn. */
  get deadFor(): number {
    return this.state === 'dead' ? this.stateTime : 0;
  }

  place(x: number, z: number, ground: Ground): void {
    this.pos.set(x, ground.heightAt(x, z), z);
    this.vel.set(0, 0, 0);
    this.root.position.copy(this.pos);
  }

  respawn(x: number, z: number, ground: Ground): void {
    this.place(x, z, ground);
    this.hp = MAX_HP;
    this.grace = 1.5;
    this.deathAction.stop();
    this.enter('move');
  }

  unlock(e: Element): void {
    if (!this.unlocked.includes(e)) this.unlocked.push(e);
    this.infusion = e;
  }

  /** Picks an unlocked element; picking the active one puts the rune away. Returns false if it is still locked. */
  selectInfusion(e: Element): boolean {
    if (!this.unlocked.includes(e)) return false;
    this.infusion = this.infusion === e ? null : e;
    return true;
  }

  /** Cycles: none → each unlocked element → none. */
  cycleInfusion(): void {
    const order: (Element | null)[] = [null, ...this.unlocked];
    this.infusion = order[(order.indexOf(this.infusion) + 1) % order.length];
  }

  bladePosition(out: THREE.Vector3): THREE.Vector3 {
    return this.blade.getWorldPosition(out);
  }

  heal(amount: number): void {
    if (this.alive) this.hp = Math.min(MAX_HP, this.hp + amount);
  }

  /** Returns true if the blow landed. */
  takeHit(from: THREE.Vector3, damage: number): boolean {
    if (this.invulnerable) return false;
    this.hp = Math.max(0, this.hp - damage);
    this.look.flash.value = 1;
    const away = new THREE.Vector3(this.pos.x - from.x, 0, this.pos.z - from.z).normalize();
    this.vel.copy(away).multiplyScalar(HURT.knockback);
    if (this.hp === 0) {
      this.enter('dead');
      this.layer(this.deathAction, 1, 0.1);
    } else {
      this.enter('hurt');
      this.grace = HURT.grace;
      this.facing = Math.atan2(-away.x, -away.z); // face the attacker
      this.layer(this.hurtAction, this.hurtAction.getClip().duration / HURT.duration, 0.05);
    }
    return true;
  }

  update(dt: number, input: PlayerInput, ground: Ground, ev: PlayerEvents): void {
    this.stateTime += dt;
    this.grace = Math.max(0, this.grace - dt);
    this.look.flash.value = Math.max(0, this.look.flash.value - dt * 6);
    const wantsMove = input.move.lengthSq() > 0.01;
    const free = this.state === 'move' || (this.state === 'attack' && this.struck);

    if (input.dodge && free) {
      this.startDodge(input.move, ev);
    } else if (input.attack) {
      if (this.state === 'move') this.startAttack(0, input.move, ev);
      else if (this.state === 'attack') this.queued = true;
    }

    const k = 1 - Math.exp(-10 * dt);
    switch (this.state) {
      case 'move': {
        const speed = input.run ? RUN : WALK;
        this.vel.lerp(new THREE.Vector3(input.move.x * speed, 0, input.move.y * speed), k);
        if (this.vel.lengthSq() > 0.04) this.facing = turnToward(this.facing, Math.atan2(this.vel.x, this.vel.z), 12, dt);
        break;
      }
      case 'dodge': {
        const p = this.stateTime / DODGE.duration;
        this.vel.copy(this.dodgeDir).multiplyScalar(DODGE.speed * Math.max(0, 1 - p * p));
        if (p >= 1) this.enter('move');
        break;
      }
      case 'attack': {
        const p = this.attackProgress();
        if (p < 0.25 && wantsMove) this.facing = turnToward(this.facing, Math.atan2(input.move.x, input.move.y), 10, dt);
        const fwd = this.forward(new THREE.Vector3());
        this.vel.copy(fwd).multiplyScalar(p < 0.35 ? ATTACK.lunge * (1 - p / 0.35) : 0);
        if (!this.struck && p >= ATTACK.hitAt[this.combo]) {
          this.struck = true;
          ev.strike(this.pos.clone().setY(this.pos.y + 1.0).addScaledVector(fwd, 0.5), fwd, this.combo);
        }
        if (this.queued && p >= ATTACK.chainFrom && this.combo < COMBO.length - 1) this.startAttack(this.combo + 1, input.move, ev);
        else if (p >= ATTACK.exitAt) this.enter('move');
        break;
      }
      case 'hurt':
      case 'dead':
        this.vel.multiplyScalar(Math.exp(-8 * dt)); // knockback slides out
        if (this.state === 'hurt' && this.stateTime >= HURT.duration) this.enter('move');
        break;
    }

    if (!moveOnGround(this.pos, this.vel, dt, RADIUS, ground)) this.vel.set(0, 0, 0);
    this.root.position.copy(this.pos);
    this.root.rotation.y = this.facing;
    this.animate(dt, ev);
  }

  private enter(state: State): void {
    this.state = state;
    this.stateTime = 0;
    for (const l of this.layers) l.target = 0;
  }

  private startDodge(move: THREE.Vector2, ev: PlayerEvents): void {
    this.enter('dodge');
    if (move.lengthSq() > 0.01) this.dodgeDir.set(move.x, 0, move.y).normalize();
    else this.forward(this.dodgeDir);
    this.facing = Math.atan2(this.dodgeDir.x, this.dodgeDir.z);
    this.layer(this.dodgeAction, this.dodgeAction.getClip().duration / DODGE.duration, 0.06);
    ev.dodge();
  }

  private startAttack(index: number, move: THREE.Vector2, ev: PlayerEvents): void {
    this.enter('attack');
    this.combo = index;
    this.queued = false;
    this.struck = false;
    const aim = move.lengthSq() > 0.01 ? new THREE.Vector3(move.x, 0, move.y).normalize() : this.forward(new THREE.Vector3());
    const target = ev.nearestTarget(this.pos);
    if (target) {
      const to = new THREE.Vector3(target.x - this.pos.x, 0, target.z - this.pos.z);
      const d = to.length();
      if (d < AIM.range && d > 1e-3 && to.dot(aim) / d > AIM.cos) aim.copy(to).divideScalar(d);
    }
    this.facing = Math.atan2(aim.x, aim.z);
    this.layer(this.attacks[index], ATTACK.timeScale, 0.08);
    ev.swing(index);
  }

  private layer(action: THREE.AnimationAction, timeScale: number, fadeIn: number): void {
    this.layers = this.layers.filter((l) => l.action !== action);
    action.reset().setEffectiveTimeScale(timeScale).play();
    this.layers.push({ action, weight: 0, target: 1, rate: 1 / fadeIn });
  }

  private attackProgress(): number {
    const a = this.attacks[this.combo];
    return a.time / a.getClip().duration;
  }

  private forward(out: THREE.Vector3): THREE.Vector3 {
    return out.set(Math.sin(this.facing), 0, Math.cos(this.facing));
  }

  private animate(dt: number, ev: PlayerEvents): void {
    let shot = 0;
    for (const l of this.layers) {
      if (l.target === 0) l.rate = 1 / 0.15; // fade out over 150 ms
      l.weight = THREE.MathUtils.clamp(l.weight + Math.sign(l.target - l.weight) * l.rate * dt, 0, 1);
      l.action.setEffectiveWeight(l.weight);
      shot += l.weight;
    }
    this.layers = this.layers.filter((l) => {
      const keep = l.target > 0 || l.weight > 0;
      if (!keep) l.action.stop();
      return keep;
    });

    // Locomotion: idle → walk → run by ground speed, scaled down under one-shot layers.
    const speed = this.state === 'move' ? Math.hypot(this.vel.x, this.vel.z) : 0;
    const a = THREE.MathUtils.clamp(speed / WALK, 0, 1);
    const b = THREE.MathUtils.clamp((speed - WALK) / (RUN - WALK), 0, 1);
    const free = 1 - Math.min(shot, 1);
    this.loco.idle.setEffectiveWeight((1 - a) * free);
    this.loco.walk.setEffectiveWeight(a * (1 - b) * free).setEffectiveTimeScale(THREE.MathUtils.clamp(speed / WALK, 0.6, 1.4));
    this.loco.run.setEffectiveWeight(a * b * free).setEffectiveTimeScale(THREE.MathUtils.clamp(speed / RUN, 0.7, 1.3));
    this.mixer.update(dt);

    // Two footfalls per gait cycle.
    if (this.state === 'move' && a > 0.3) {
      const gait = b > 0.5 ? this.loco.run : this.loco.walk;
      const half = Math.floor((gait.time / gait.getClip().duration) * 2);
      if (half !== this.lastStep) ev.step(b > 0.5 ? 1 : 0.6);
      this.lastStep = half;
    }
  }
}
