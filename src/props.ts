import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { glowMaterial } from './character';
import type { Particles } from './fx';
import { MAT, gvPatch } from './gvMaterial';
import { rng, vnoise } from './noise';
import type { Collider } from './world';

type Kind = 'crate' | 'urn';

interface Prop {
  kind: Kind;
  mesh: THREE.Mesh;
  radius: number;
  broken: boolean;
  /** Seconds until a broken prop may come back (only while the player is away). */
  respawn: number;
}

interface Heart { mesh: THREE.Mesh; age: number }

const WOOD = new THREE.Color(0.42, 0.27, 0.13);
const CLAY = new THREE.Color(0.55, 0.3, 0.17);
const HEART = new THREE.Color(2.6, 0.45, 0.5);
const RESPAWN_AFTER = 60;
const HEART_CHANCE = 0.5;

let materials: { crate: THREE.Material; band: THREE.Material; urn: THREE.Material; heart: THREE.Material } | null = null;

/** Crates and urns that splinter when struck; urns sometimes leave a heart that heals. */
export class Props {
  readonly group = new THREE.Group();
  private readonly props: Prop[] = [];
  private hearts: Heart[] = [];
  private readonly heartGeo = new THREE.OctahedronGeometry(0.16, 0);

  constructor(spots: [Kind, number, number][], heightAt: (x: number, z: number) => number) {
    materials ??= {
      crate: gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.36, 0.23, 0.11) }), { mat: MAT.bark }),
      band: gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.2, 0.19, 0.18) }), { mat: MAT.stone }),
      urn: gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.5, 0.27, 0.15) }), { mat: MAT.stone }),
      heart: glowMaterial({ value: HEART }),
    };
    const crateGeo = makeCrateGeometry();
    const urnGeo = makeUrnGeometry();
    const r = rng(5);
    for (const [kind, x, z] of spots) {
      const mesh = kind === 'crate'
        ? new THREE.Mesh(crateGeo, [materials.crate, materials.band, materials.band])
        : new THREE.Mesh(urnGeo, materials.urn);
      mesh.position.set(x, heightAt(x, z), z);
      mesh.rotation.y = r() * Math.PI * 2;
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      this.props.push({ kind, mesh, radius: kind === 'crate' ? 0.5 : 0.35, broken: false, respawn: 0 });
    }
  }

  colliders(): Collider[] {
    return this.props.filter((p) => !p.broken).map((p) => ({ x: p.mesh.position.x, z: p.mesh.position.z, r: p.radius }));
  }

  /** Breaks every standing prop in reach of a blow. Returns how many broke. */
  strike(origin: THREE.Vector3, dir: THREE.Vector3, reach: number, particles: Particles): number {
    let n = 0;
    for (const p of this.props) {
      if (p.broken) continue;
      const toX = p.mesh.position.x - origin.x, toZ = p.mesh.position.z - origin.z;
      const d = Math.hypot(toX, toZ);
      if (d > reach + p.radius || (toX * dir.x + toZ * dir.z) / Math.max(d, 1e-3) < 0) continue;
      this.shatter(p, dir, particles);
      n++;
    }
    return n;
  }

  /** Floats hearts, collects them on touch (returns HP healed), and respawns props out of sight. */
  update(dt: number, t: number, player: THREE.Vector3): number {
    let healed = 0;
    this.hearts = this.hearts.filter((h) => {
      h.age += dt;
      h.mesh.position.y += Math.sin(t * 3 + h.age) * 0.004;
      h.mesh.rotation.y += dt * 2;
      const taken = h.mesh.position.distanceTo(player) < 1.1;
      if (taken) healed++;
      if (taken || h.age > 30) {
        this.group.remove(h.mesh);
        return false;
      }
      return true;
    });
    for (const p of this.props) {
      if (!p.broken) continue;
      p.respawn -= dt;
      if (p.respawn <= 0 && p.mesh.position.distanceTo(player) > 25) {
        p.broken = false;
        p.mesh.visible = true;
      }
    }
    return healed;
  }

  private shatter(p: Prop, dir: THREE.Vector3, particles: Particles): void {
    p.broken = true;
    p.respawn = RESPAWN_AFTER;
    p.mesh.visible = false;
    const at = p.mesh.position.clone().setY(p.mesh.position.y + 0.45);
    const color = p.kind === 'crate' ? WOOD : CLAY;
    particles.emit({
      at, count: 22, color, speed: [2, 5], dir: dir.clone().setY(0.6).normalize(), spread: 0.8,
      life: [0.7, 1.5], size: [0.06, 0.13], gravity: 10, drag: 1.2,
    });
    particles.emit({
      at, count: 10, color: color.clone().multiplyScalar(0.6), speed: [0.5, 1.5], dir: new THREE.Vector3(0, 1, 0), spread: 1,
      life: [0.5, 1], size: [0.05, 0.09], gravity: 1, drag: 3,
    });
    if (p.kind === 'urn' && Math.random() < HEART_CHANCE) {
      const mesh = new THREE.Mesh(this.heartGeo, materials!.heart);
      mesh.position.copy(at).setY(at.y + 0.3);
      this.group.add(mesh);
      this.hearts.push({ mesh, age: 0 });
    }
  }
}

/** Plank box with two darker iron bands (material groups: body, band, band). */
function makeCrateGeometry(): THREE.BufferGeometry {
  const body = new THREE.BoxGeometry(0.8, 0.8, 0.8).translate(0, 0.4, 0);
  const bands = [0.12, 0.68].map((y) => new THREE.BoxGeometry(0.84, 0.07, 0.84).translate(0, y, 0));
  return mergeGeometries([body, ...bands], true);
}

/** Lathed clay urn with a slightly uneven rim. */
function makeUrnGeometry(): THREE.BufferGeometry {
  const profile = [[0.0, 0], [0.18, 0.02], [0.3, 0.2], [0.33, 0.38], [0.26, 0.6], [0.15, 0.72], [0.17, 0.8], [0.13, 0.82]]
    .map(([x, y]) => new THREE.Vector2(x, y));
  const geo = new THREE.LatheGeometry(profile, 12);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const wobble = 1 + (vnoise(p.getX(i) * 6, p.getZ(i) * 6 + p.getY(i) * 3, 12) - 0.5) * 0.12;
    p.setXYZ(i, p.getX(i) * wobble, p.getY(i), p.getZ(i) * wobble);
  }
  geo.computeVertexNormals();
  return geo;
}
