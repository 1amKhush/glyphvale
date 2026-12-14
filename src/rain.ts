import * as THREE from 'three';
import type { Particles } from './fx';
import { MAT, gvPatch } from './gvMaterial';
import { rng } from './noise';

const COUNT = 4000;
const RADIUS = 24;
const HEIGHT = 18;
const SPEED = 14;
const LENGTH = 0.7;
/** Horizontal drift per unit wind, relative to fall speed; streak slant follows it. */
const DRIFT = 0.12;

/**
 * World-space rain: line streaks animated entirely on the GPU, wrapped into a cylinder that
 * follows the camera. Drops stay world-anchored (parallax is correct) without any CPU work.
 */
export class Rain {
  readonly mesh: THREE.LineSegments;
  private splashDebt = 0;
  private readonly splashColor = new THREE.Color(0.6, 0.65, 0.75);

  constructor() {
    const r = rng(99);
    const pos = new Float32Array(COUNT * 6);
    const tail = new Float32Array(COUNT * 2);
    for (let i = 0; i < COUNT; i++) {
      const b = [r(), r(), r()];
      pos.set(b, i * 6);
      pos.set(b, i * 6 + 3);
      tail[i * 2 + 1] = 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aTail', new THREE.BufferAttribute(tail, 1));
    const D = 2 * RADIUS;
    const mat = gvPatch(new THREE.LineBasicMaterial(), {
      mat: MAT.rain,
      vertexHead: 'attribute float aTail;\n',
      vertex: /* glsl */ `
        vec2 drift = uWindPhase * ${((SPEED * DRIFT) / 0.6).toFixed(3)};
        vec2 rel = mod(position.xz * ${D.toFixed(1)} + drift - cameraPosition.xz + ${RADIUS.toFixed(1)}, ${D.toFixed(1)}) - ${RADIUS.toFixed(1)};
        float y = mod(position.y * ${HEIGHT.toFixed(1)} - uTime * ${SPEED.toFixed(1)}, ${HEIGHT.toFixed(1)}) + cameraPosition.y - ${(HEIGHT * 0.45).toFixed(1)};
        vec3 fallDir = normalize(vec3(uWind.x * ${DRIFT}, -1.0, uWind.y * ${DRIFT}));
        gvW = vec4(cameraPosition.x + rel.x, y, cameraPosition.z + rel.y, 1.0) - vec4(fallDir * aTail * ${LENGTH.toFixed(2)}, 0.0);
        vGv = vec3(gvHash(position.xz * 91.0), 0.0, 0.0);
        if (gvCave(gvW.xyz).x < 0.5) gvW.y -= 1000.0; // no rain inside the cave`,
      albedo: `diffuseColor.rgb = mix(uSkyHorizon, vec3(0.75, 0.8, 0.9), 0.35) * (0.6 + uLightning * 3.0);`,
    });
    this.mesh = new THREE.LineSegments(geo, mat);
    this.mesh.frustumCulled = false;
    geo.setDrawRange(0, 0);
  }

  /** Screen-space fall direction, for picking | / \ glyphs. */
  static fallDirection(out: THREE.Vector3, wind: THREE.Vector2): THREE.Vector3 {
    return out.set(wind.x * DRIFT, -1, wind.y * DRIFT).normalize();
  }

  update(dt: number, amount: number, around: THREE.Vector3, heightAt: (x: number, z: number) => number, particles: Particles): void {
    this.mesh.geometry.setDrawRange(0, Math.floor(COUNT * amount) * 2);
    // Splashes: tiny bursts on the ground near the player.
    this.splashDebt += dt * 90 * amount;
    for (; this.splashDebt >= 1; this.splashDebt--) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * 12;
      const x = around.x + Math.cos(a) * d, z = around.z + Math.sin(a) * d;
      particles.emit({
        at: new THREE.Vector3(x, heightAt(x, z) + 0.03, z), count: 2, color: this.splashColor,
        speed: [0.6, 1.4], dir: new THREE.Vector3(0, 1, 0), spread: 0.6, life: [0.12, 0.25], size: [0.03, 0.05], gravity: 9, drag: 1,
      });
    }
  }
}
