import * as THREE from 'three';
import { CAVE, caveQuery, groundHeight } from './world';

/**
 * Third-person orbit camera: follows a target with a little velocity lead, pulls in and levels out
 * inside the cave tunnel (staying within the rock tube), never dips under the ground, and shakes
 * with `trauma` (shake ∝ trauma², decaying).
 */
export class FollowCamera {
  yaw: number;
  pitch: number;
  dist: number;
  /** 0..1 camera shake; add to it on impacts, it decays by itself. */
  trauma = 0;
  private inCave = 0; // 0..1, eases in when the target enters the tunnel
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  constructor(readonly camera: THREE.PerspectiveCamera, view: [number, number, number]) {
    [this.yaw, this.pitch, this.dist] = view;
  }

  /** Mouse look (pixels moved) scaled by sensitivity (1 = default). */
  turn(dx: number, dy: number, sensitivity: number): void {
    this.yaw -= dx * 0.004 * sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.003 * sensitivity, 0.05, 1.2);
  }

  zoom(wheelDelta: number): void {
    this.dist = THREE.MathUtils.clamp(this.dist * Math.exp(wheelDelta * 0.001), 4, 24);
  }

  shake(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  /** Next update jumps straight to the target instead of easing (e.g. leaving the title screen). */
  snap(): void {
    this.pos.set(0, 0, 0);
    this.look.set(0, 0, 0);
  }

  update(dt: number, t: number, at: THREE.Vector3, vel: THREE.Vector3): void {
    const target = new THREE.Vector3(at.x, at.y + 1.4, at.z).addScaledVector(vel, 0.08);
    const footprint = caveQuery(at.x, null, at.z);
    const inside = footprint.wall < 0 && footprint.along > 0.3 ? 1 : 0;
    this.inCave += (inside - this.inCave) * (1 - Math.exp(-4 * dt));
    const d = THREE.MathUtils.lerp(this.dist, Math.min(this.dist, 4.4), this.inCave);
    const pt = THREE.MathUtils.lerp(this.pitch, Math.min(this.pitch, 0.24), this.inCave);
    const want = new THREE.Vector3(Math.sin(this.yaw) * Math.cos(pt), Math.sin(pt), Math.cos(this.yaw) * Math.cos(pt))
      .multiplyScalar(d)
      .add(target);
    want.y = Math.max(want.y, groundHeight(want.x, want.z) + 0.6);
    if (this.inCave > 0.01) {
      const h = caveQuery(want.x, want.y, want.z);
      const off = this.tmp.subVectors(want, h.center);
      const max = h.radius - 0.6;
      if (off.length() > max) want.copy(h.center).addScaledVector(off.normalize(), max);
      want.y = Math.max(want.y, CAVE.floor + 0.5);
    }
    const k = 1 - Math.exp(-10 * dt);
    this.pos.lerp(want, this.pos.lengthSq() === 0 ? 1 : k);
    this.look.lerp(target, this.look.lengthSq() === 0 ? 1 : k);

    this.trauma = Math.max(0, this.trauma - dt * 1.8);
    const s = this.trauma * this.trauma * 0.25;
    this.camera.position.copy(this.pos).add(this.tmp.set(Math.sin(t * 61) * s, Math.sin(t * 53 + 1) * s, Math.sin(t * 47 + 2) * s));
    this.camera.lookAt(this.look);
  }
}
