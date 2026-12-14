import * as THREE from 'three';
import { MAT, gvPatch } from './gvMaterial';
import { heightAt } from './world';

const UP = new THREE.Vector3(0, 1, 0);
let materials:{ post: THREE.Material; straw: THREE.Material } | null = null;

/** Straw training dummy on a springy post: something to hit while the combat feel is tuned. */
export class Dummy {
  readonly group = new THREE.Group();
  readonly radius = 0.45;
  private readonly pivot = new THREE.Group();
  private readonly tilt = new THREE.Vector2();
  private readonly tiltVel = new THREE.Vector2();

  constructor(x: number, z: number) {
    materials ??= {
      post: gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.2, 0.12, 0.06) }), { mat: MAT.bark }),
      // Straw uses the bark ramp: its | ! l I glyphs read as fibres.
      straw: gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.55, 0.42, 0.16) }), { mat: MAT.bark }),
    };
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 1.9, 6).translate(0, 0.95, 0), materials.post);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.3, 5).rotateZ(Math.PI / 2).translate(0, 1.45, 0), materials.post);
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.55, 3, 8).translate(0, 1.2, 0), materials.straw);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6).translate(0, 1.85, 0), materials.straw);
    this.pivot.add(post, bar, body, head);
    this.pivot.traverse((o) => (o.castShadow = o.receiveShadow = true));
    this.group.add(this.pivot);
    this.group.position.set(x, heightAt(x, z) - 0.1, z);
    this.group.rotation.y = Math.random() * Math.PI;
  }

  get position(): THREE.Vector3 {
    return this.group.position;
  }

  /** World-space point where blows land. */
  hitPoint(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.group.position).setY(this.group.position.y + 1.25);
  }

  hit(dir: THREE.Vector3, strength: number): void {
    const local = dir.clone().applyAxisAngle(UP, -this.group.rotation.y);
    this.tiltVel.x += local.x * strength;
    this.tiltVel.y += local.z * strength;
  }

  update(dt: number): void {
    // Damped spring back to upright.
    const k = 60, c = 5;
    this.tiltVel.x += (-k * this.tilt.x - c * this.tiltVel.x) * dt;
    this.tiltVel.y += (-k * this.tilt.y - c * this.tiltVel.y) * dt;
    this.tilt.addScaledVector(this.tiltVel, dt);
    this.pivot.rotation.set(this.tilt.y, 0, -this.tilt.x);
  }
}
