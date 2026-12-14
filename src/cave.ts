import * as THREE from 'three';
import type { Particles } from './fx';
import { MAT, gvPatch } from './gvMaterial';
import { vnoise } from './noise';
import { CAVE } from './world';

const FLAME = new THREE.Color(3, 1.5, 0.45);

interface Torch { light: THREE.PointLight; flame: THREE.Vector3; base: number; seed: number }

/** The cave's rock tube and torches. Its chamber holds a rune-stone (placed by the quest). */
export class Cave {
  readonly group = new THREE.Group();
  /** Where the chamber's rune-stone stands (the far end) and the way it faces (toward the entrance). */
  readonly runeSpot: { position: THREE.Vector3; facing: number };
  private readonly torches: Torch[] = [];
  private emberDebt = 0;

  constructor() {
    this.group.add(makeTube(), makeLintel());
    const n = CAVE.nodes;

    // Torches on alternating walls; the chamber gets two.
    const spots: [number, number][] = [[1, 1], [2, -1], [3, 1], [3, -1]];
    spots.forEach(([i, side], k) => {
      const a = n[i].p, b = n[Math.min(i + 1, n.length - 1)].p;
      const dir = new THREE.Vector3().subVectors(b, a).setY(0).normalize();
      const wallSide = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(side);
      const at = a.clone().addScaledVector(wallSide, n[i].r - 0.35).setY(CAVE.floor + 1.7);
      const flame = at.clone().addScaledVector(wallSide, -0.25).setY(CAVE.floor + 2.05);
      this.group.add(makeSconce(at, flame));
      const light = new THREE.PointLight(new THREE.Color(1, 0.55, 0.22), 0, 11, 2);
      light.position.copy(flame);
      this.group.add(light);
      this.torches.push({ light, flame, base: 5, seed: k * 13.7 });
    });

    const end = n[3].p.clone().lerp(n[4].p, 0.35).setY(CAVE.floor);
    this.runeSpot = { position: end, facing: Math.atan2(n[2].p.x - end.x, n[2].p.z - end.z) };
  }

  /**
   * Torch lights cost every lit pixel in the scene, so they only exist near the cave.
   * Toggling changes the light count (a one-off shader variant per state), hence the hysteresis.
   */
  setActive(distanceToMouth: number): void {
    const on = this.torches[0].light.visible ? distanceToMouth < 40 : distanceToMouth < 35;
    for (const t of this.torches) t.light.visible = on;
  }

  update(t: number, dt: number, particles: Particles): void {
    if (!this.torches[0].light.visible) return;
    for (const torch of this.torches) {
      // Two noise rates make an uneven, living flicker.
      const f = vnoise(t * 7 + torch.seed, torch.seed) * 0.6 + vnoise(t * 17 + torch.seed, 3.3) * 0.4;
      torch.light.intensity = torch.base * (0.7 + 0.5 * f);
    }

    this.emberDebt += dt * 14 * this.torches.length;
    for (; this.emberDebt >= 1; this.emberDebt--) {
      const torch = this.torches[Math.floor(Math.random() * this.torches.length)];
      particles.emit({
        at: torch.flame.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.12, 0, (Math.random() - 0.5) * 0.12)),
        count: 1, color: FLAME, speed: [0.3, 1.1], dir: new THREE.Vector3(0, 1, 0), spread: 0.35,
        life: [0.25, 0.6], size: [0.04, 0.08], gravity: -1.5, drag: 2,
      });
    }
  }
}

/** Rock tube along the cave axis: radius follows the nodes, walls are lumpy, the floor is flat. */
function makeTube(): THREE.Mesh {
  const n = CAVE.nodes;
  const curve = new THREE.CatmullRomCurve3(n.map((x) => x.p));
  const geo = new THREE.TubeGeometry(curve, 160, 1, 18, false);
  // Radius at arc-length fraction u, interpolated between the nodes' own fractions.
  const samples = curve.getSpacedPoints(400);
  const nodeU = n.map((node) => {
    let best = 0, bestD = Infinity;
    samples.forEach((p, i) => {
      const d = p.distanceToSquared(node.p);
      if (d < bestD) [best, bestD] = [i / 400, d];
    });
    return best;
  });
  const radiusAt = (u: number) => {
    let i = 0;
    while (i < n.length - 2 && nodeU[i + 1] < u) i++;
    const t = THREE.MathUtils.clamp((u - nodeU[i]) / (nodeU[i + 1] - nodeU[i]), 0, 1);
    return THREE.MathUtils.lerp(n[i].r, n[i + 1].r, t);
  };
  const pos = geo.attributes.position, uv = geo.attributes.uv;
  const v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const u = uv.getX(i);
    curve.getPointAt(u, c);
    v.fromBufferAttribute(pos, i).sub(c); // unit radial offset
    const lump = 0.82 + vnoise(c.x * 0.9 + v.x * 2, c.z * 0.9 + v.y * 2 + v.z, 71) * 0.4;
    v.multiplyScalar(radiusAt(u) * lump).add(c);
    v.y = Math.max(v.y, CAVE.floor);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const mat = gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.24, 0.22, 0.21), side: THREE.BackSide }), {
    mat: MAT.stone,
    uniforms: { uFloor: { value: CAVE.floor } },
    albedo: /* glsl */ `
      float strata = gvNoise(vec2(vGvWorld.y * 3.0, (vGvWorld.x + vGvWorld.z) * 0.4));
      diffuseColor.rgb *= 0.7 + 0.6 * strata;
      gvVar = strata;
      if (vGvWorld.y < uFloor + 0.05) {
        diffuseColor.rgb = mix(vec3(0.16, 0.12, 0.08), vec3(0.24, 0.19, 0.13), gvNoise(vGvWorld.xz * 2.0));
        gvMat = ${MAT.dirt}.0;
        gvVar = gvHash(floor(vGvWorld.xz * 5.0));
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = mesh.receiveShadow = true; // the roof keeps sun and moon out
  return mesh;
}

/** A boulder wedged over the mouth: frames the arch and hides where the tube meets the cliff. */
function makeLintel(): THREE.Mesh {
  const m = CAVE.nodes[0];
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(p, i);
    v.multiplyScalar(0.8 + vnoise(v.x * 1.7 + 4, v.y * 1.7 + v.z, 88) * 0.45);
    p.setXYZ(i, v.x * 3.4, v.y * 1.1, v.z * 1.6);
  }
  g.computeVertexNormals(); // icosahedra are already non-indexed: faceted normals
  const mesh = new THREE.Mesh(g, gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.3, 0.28, 0.26) }), { mat: MAT.stone }));
  mesh.position.set(m.p.x, m.p.y + m.r + 0.2, m.p.z + 0.3);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

let sconceMaterial: THREE.Material | null = null;
function makeSconce(wall: THREE.Vector3, flame: THREE.Vector3): THREE.Mesh {
  sconceMaterial ??= gvPatch(new THREE.MeshLambertMaterial({ color: new THREE.Color(0.18, 0.11, 0.06) }), { mat: MAT.bark });
  const len = wall.distanceTo(flame) + 0.25;
  const geo = new THREE.CylinderGeometry(0.035, 0.05, len, 5).translate(0, len / 2, 0);
  const mesh = new THREE.Mesh(geo, sconceMaterial);
  mesh.position.copy(wall).setY(wall.y - 0.2);
  mesh.lookAt(flame);
  mesh.rotateX(Math.PI / 2); // cylinders point up; aim the stick from wall to flame
  return mesh;
}
