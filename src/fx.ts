import * as THREE from 'three';
import { MAT, gvPatch } from './gvMaterial';

export interface Burst {
  at: THREE.Vector3;
  count: number;
  color: THREE.Color;
  /** Initial speed range, m/s. */
  speed: [number, number];
  /** Bias direction (normalised); spread mixes in a random direction. */
  dir?: THREE.Vector3;
  spread?: number;
  life: [number, number];
  size: [number, number];
  gravity?: number;
  drag?: number;
}

const MAX = 1536;

/** CPU-simulated particles drawn as tiny unlit blobs; the ASCII pass turns them into bright FX glyphs. */
export class Particles {
  readonly mesh: THREE.InstancedMesh;
  private readonly pos = new Float32Array(MAX * 3);
  private readonly vel = new Float32Array(MAX * 3);
  private readonly life = new Float32Array(MAX);
  private readonly maxLife = new Float32Array(MAX);
  private readonly size = new Float32Array(MAX);
  private readonly gravity = new Float32Array(MAX);
  private readonly drag = new Float32Array(MAX);
  private next = 0;
  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();

  constructor() {
    const mat = gvPatch(new THREE.MeshBasicMaterial({ fog: false }), { mat: MAT.fx });
    this.mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), mat, MAX);
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, new THREE.Color()); // allocate instanceColor
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX; i++) this.mesh.setMatrixAt(i, this.m);
  }

  emit(b: Burst): void {
    const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);
    for (let n = 0; n < b.count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % MAX;
      this.v.randomDirection();
      if (b.dir) this.v.lerp(b.dir, 1 - (b.spread ?? 0.5)).normalize();
      this.v.multiplyScalar(rand(b.speed));
      this.pos.set([b.at.x, b.at.y, b.at.z], i * 3);
      this.vel.set([this.v.x, this.v.y, this.v.z], i * 3);
      this.maxLife[i] = this.life[i] = rand(b.life);
      this.size[i] = rand(b.size);
      this.gravity[i] = b.gravity ?? 9;
      this.drag[i] = b.drag ?? 2;
      this.mesh.setColorAt(i, b.color);
    }
    this.mesh.instanceColor!.needsUpdate = true;
  }

  update(dt: number): void {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = Math.exp(-this.drag[i] * dt);
      const o = i * 3;
      this.vel[o] *= k;
      this.vel[o + 1] = this.vel[o + 1] * k - this.gravity[i] * dt;
      this.vel[o + 2] *= k;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
      const sz = this.life[i] > 0 ? this.size[i] * Math.sqrt(this.life[i] / this.maxLife[i]) : 0;
      this.m.compose(this.v.fromArray(this.pos, o), this.q, this.s.setScalar(sz));
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
