import * as THREE from 'three';
import { glowMaterial } from './character';
import type { Enemy } from './enemy';
import type { Particles } from './fx';
import { MAT, gvPatch } from './gvMaterial';
import { rng } from './noise';

const DORMANT = new THREE.Color(0.25, 1.3, 1.6);
const AWAKE = new THREE.Color(3.0, 2.1, 0.6);
const MOTE = new THREE.Color(2.6, 1.9, 0.6);

let stoneMaterial: THREE.Material | null = null;
const stoneMat = () =>
  (stoneMaterial ??= gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.2, 0.2, 0.23) }), { mat: MAT.stone }));

/** A tapered, chipped monolith of the given size; non-indexed so each facet gets its own glyph. */
function monolith(w: number, h: number, d: number, seed: number): THREE.BufferGeometry {
  const r = rng(seed);
  let geo: THREE.BufferGeometry = new THREE.BoxGeometry(w, h, d, 3, 6, 2).translate(0, h / 2, 0);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const taper = 1 - (y / h) * 0.3;
    p.setXYZ(i, p.getX(i) * taper + (r() - 0.5) * 0.06, y + (y > h * 0.96 ? (r() - 0.5) * 0.3 : 0), p.getZ(i) * taper + (r() - 0.5) * 0.05);
  }
  geo = geo.toNonIndexed();
  geo.computeVertexNormals();
  return geo;
}

/** A rune-stone: dim cyan while dormant, burning gold once awakened. */
export class RuneStone {
  readonly group = new THREE.Group();
  awakened = false;
  private readonly glow = { value: DORMANT.clone() };
  private wake = 0; // 0..1 transition
  private moteDebt = 0;

  constructor(readonly name: string, readonly position: THREE.Vector3, facing: number) {
    const stone = new THREE.Mesh(monolith(1.1, 2.8, 0.55, 404), stoneMat());
    stone.castShadow = stone.receiveShadow = true;
    this.group.add(stone);
    // Carved strokes on the face.
    const strokes: [number, number, number, number][] = [[0, 2.2, 0.08, 0.7], [-0.18, 1.75, 0.5, 0.06], [0.12, 1.45, 0.06, 0.55], [-0.1, 1.0, 0.45, 0.06], [0.05, 0.75, 0.06, 0.4]];
    const runeMat = glowMaterial(this.glow);
    for (const [x, y, w, h] of strokes) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), runeMat);
      m.position.set(x, y, 0.27 * (1 - (y / 2.8) * 0.3) + 0.01);
      this.group.add(m);
    }
    this.group.position.copy(position);
    this.group.rotation.y = facing;
  }

  awaken(): void {
    this.awakened = true;
  }

  update(t: number, dt: number, particles: Particles): void {
    this.wake = Math.min(1, this.wake + (this.awakened ? dt * 0.8 : 0));
    const pulse = this.awakened ? 0.85 + 0.15 * Math.sin(t * 3) : 0.7 + 0.3 * Math.sin(t * 1.7);
    this.glow.value.lerpColors(DORMANT, AWAKE, this.wake).multiplyScalar(pulse);
    if (!this.awakened) return;
    // Gold motes drifting up around an awakened stone.
    this.moteDebt += dt * 10;
    for (; this.moteDebt >= 1; this.moteDebt--) {
      const a = Math.random() * Math.PI * 2;
      particles.emit({
        at: this.position.clone().add(new THREE.Vector3(Math.cos(a) * 0.9, 0.2 + Math.random() * 2.4, Math.sin(a) * 0.9)),
        count: 1, color: MOTE, speed: [0.2, 0.6], dir: new THREE.Vector3(0, 1, 0), spread: 0.3,
        life: [0.8, 1.6], size: [0.03, 0.06], gravity: -0.6, drag: 1,
      });
    }
  }
}

/** The stone circle where the guardian rises; its stones light up as rune-stones are awakened. */
export class Henge {
  readonly group = new THREE.Group();
  readonly colliders: { x: number; z: number; r: number }[] = [];
  private readonly glows: { value: THREE.Color }[] = [];

  constructor(readonly center: THREE.Vector3, readonly radius: number, heightAt: (x: number, z: number) => number) {
    const r = rng(9);
    const count = 9;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + 0.2;
      const x = center.x + Math.cos(a) * radius, z = center.z + Math.sin(a) * radius;
      const h = 2.2 + r() * 1.4;
      const g = new THREE.Group();
      const stone = new THREE.Mesh(monolith(0.9, h, 0.6, 500 + i), stoneMat());
      stone.castShadow = stone.receiveShadow = true;
      const glow = { value: new THREE.Color(0, 0, 0) };
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.06, h * 0.5, 0.04), glowMaterial(glow));
      band.position.set(0, h * 0.5, 0.31);
      g.add(stone, band);
      g.position.set(x, heightAt(x, z) - 0.15, z);
      g.rotation.y = -a - Math.PI / 2; // face the centre
      g.rotation.z = (r() - 0.5) * 0.12;
      this.group.add(g);
      this.glows.push(glow);
      this.colliders.push({ x, z, r: 0.55 });
    }
  }

  /** Light one third of the ring per awakened rune-stone; `active` makes the whole ring blaze. */
  setPower(awakened: number, total: number, active: boolean, t: number): void {
    this.glows.forEach((g, i) => {
      const lit = active || i < Math.round((awakened / total) * this.glows.length);
      if (lit) g.value.copy(AWAKE).multiplyScalar(active ? 1 + 0.4 * Math.sin(t * 6 + i) : 0.7);
      else g.value.setRGB(0, 0, 0);
    });
  }
}

export interface Objective {
  stone: RuneStone;
  /** Enemies that keep the stone sealed while any of them stands. */
  guards: Enemy[];
}

/** Stones that are awake, and which one (if any) the player can act on right now. */
export class Quest {
  constructor(readonly objectives: Objective[]) {}

  get awakened(): number {
    return this.objectives.filter((o) => o.stone.awakened).length;
  }

  get complete(): boolean {
    return this.awakened === this.objectives.length;
  }

  /** The dormant stone within reach, and whether its guards still stand. */
  nearby(p: THREE.Vector3): { objective: Objective; sealed: boolean } | null {
    for (const o of this.objectives) {
      if (o.stone.awakened || o.stone.position.distanceTo(p) > 2.6) continue;
      return { objective: o, sealed: o.guards.some((g) => g.alive) };
    }
    return null;
  }
}
