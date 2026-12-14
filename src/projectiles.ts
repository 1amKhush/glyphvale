import * as THREE from 'three';
import { glowMaterial } from './character';
import type { Particles } from './fx';

const SPEED = 17;
const LIFE = 2;
const BOLT = new THREE.Color(3, 1.1, 0.35);

interface Bolt { mesh: THREE.Mesh; vel: THREE.Vector3; age: number }

export interface BoltTarget {
  /** Point to test hits against (chest height) and whether a hit is possible right now. */
  point: THREE.Vector3;
  /** Called on contact; returns true if the bolt was absorbed (a dodging target lets it pass). */
  hit(from: THREE.Vector3): boolean;
}

/** Crossbow bolts: fast glowing streaks you can dodge through. */
export class Projectiles {
  readonly group = new THREE.Group();
  private bolts: Bolt[] = [];
  private readonly geo = new THREE.BoxGeometry(0.06, 0.06, 0.7);
  private readonly mat = glowMaterial({ value: BOLT });

  fire(from: THREE.Vector3, dir: THREE.Vector3): void {
    const mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.position.copy(from);
    mesh.lookAt(from.clone().add(dir));
    this.group.add(mesh);
    this.bolts.push({ mesh, vel: dir.clone().normalize().multiplyScalar(SPEED), age: 0 });
  }

  update(dt: number, target: BoltTarget, groundAt: (x: number, z: number) => number, particles: Particles): void {
    this.bolts = this.bolts.filter((b) => {
      b.age += dt;
      const prev = b.mesh.position.clone();
      b.mesh.position.addScaledVector(b.vel, dt);
      // Swept test: closest approach of this frame's segment to the target point.
      const seg = b.mesh.position.clone().sub(prev);
      const t = THREE.MathUtils.clamp(target.point.clone().sub(prev).dot(seg) / Math.max(seg.lengthSq(), 1e-6), 0, 1);
      const closest = prev.clone().addScaledVector(seg, t);
      let done = b.age > LIFE;
      if (!done && closest.distanceTo(target.point) < 0.55) done = target.hit(prev);
      if (!done && b.mesh.position.y < groundAt(b.mesh.position.x, b.mesh.position.z)) {
        done = true;
        particles.emit({
          at: b.mesh.position.clone(), count: 6, color: BOLT.clone().multiplyScalar(0.5), speed: [1, 2.5],
          dir: new THREE.Vector3(0, 1, 0), spread: 0.8, life: [0.2, 0.4], size: [0.03, 0.05], gravity: 6, drag: 2,
        });
      }
      if (done) this.group.remove(b.mesh);
      return !done;
    });
  }
}
