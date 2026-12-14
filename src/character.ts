import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { MAT, gvPatch, type MatId } from './gvMaterial';
import type { Collider } from './world';

const loader = new GLTFLoader();
const cache = new Map<string, Promise<GLTF>>();

/** Loads a glTF once and strips root X/Z translation from its clips, so controllers own movement. */
export function loadGltf(url: string): Promise<GLTF> {
  let p = cache.get(url);
  if (!p) {
    p = loader.loadAsync(url).then((gltf) => {
      for (const clip of gltf.animations) {
        for (const track of clip.tracks) {
          if (track.name !== 'root.position') continue;
          for (let i = 0; i < track.values.length; i += 3) track.values[i] = track.values[i + 2] = 0;
        }
      }
      return gltf;
    });
    cache.set(url, p);
  }
  return p;
}

/** Per-instance shading controls shared by all of a character's body materials. */
export interface Look {
  /** 0..1 blend toward white: hit flash. */
  flash: { value: number };
  /** Multiplies lit colour: telegraphs, status. */
  tint: { value: THREE.Color };
}

// A cool rim from the sky (stronger at night) carves the silhouette, so the half-size glyphs show form, not a flat blob.
const LOOK_LIGHT = /* glsl */ `
  float gvRim = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.5);
  outgoingLight += vec3(0.35, 0.45, 0.75) * gvRim * mix(0.35, 0.9, uNight) * gvAO;
  outgoingLight = mix(outgoingLight * uTint, vec3(1.6), uFlash);`;

export function bodyMaterial(src: THREE.MeshStandardMaterial, mat: MatId, look: Look): THREE.Material {
  return gvPatch(new THREE.MeshLambertMaterial({ map: src.map, color: src.color }), {
    mat,
    uniforms: { uFlash: look.flash, uTint: look.tint },
    light: LOOK_LIGHT,
  });
}

/** Glowing parts (eyes) render as bright FX glyphs; their colour is a live uniform. */
export function glowMaterial(color: { value: THREE.Color }): THREE.Material {
  return gvPatch(new THREE.MeshBasicMaterial(), {
    mat: MAT.fx,
    uniforms: { uGlow: color },
    albedo: `diffuseColor.rgb = uGlow;`,
  });
}

export interface Rig {
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  action(name: string): THREE.AnimationAction;
}

/**
 * Instantiates a skinned glTF: clones it, swaps materials via `material`, normalises its height
 * to `height` metres with the feet at y = 0, and wraps the clips in a mixer.
 */
export function instantiate(gltf: GLTF, height: number, material: (mesh: THREE.Mesh) => THREE.Material | null): Rig {
  const model = cloneSkinned(gltf.scene);
  model.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const m = material(o);
    if (!m) {
      o.visible = false;
      return;
    }
    o.material = m;
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false; // skinned bounds follow the bind pose, not the animation
  });
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model, true);
  const scale = height / (box.max.y - box.min.y);
  const wrapper = new THREE.Group();
  model.scale.setScalar(scale);
  model.position.y = -box.min.y * scale;
  wrapper.add(model);

  const mixer = new THREE.AnimationMixer(model);
  return {
    model: wrapper,
    mixer,
    action(name) {
      const clip = THREE.AnimationClip.findByName(gltf.animations, name);
      if (!clip) throw new Error(`clip ${name} missing`);
      return mixer.clipAction(clip);
    },
  };
}

export function playOnce(a: THREE.AnimationAction): THREE.AnimationAction {
  a.setLoop(THREE.LoopOnce, 1);
  a.clampWhenFinished = true;
  return a;
}

export interface Ground {
  heightAt(x: number, z: number): number;
  walkable(x: number, z: number): boolean;
  colliders: readonly Collider[];
}

/** Moves `pos` by `vel·dt`, pushed out of colliders; stops at unwalkable or too-steep ground. Returns false if blocked. */
export function moveOnGround(pos: THREE.Vector3, vel: THREE.Vector3, dt: number, radius: number, ground: Ground): boolean {
  let nx = pos.x + vel.x * dt;
  let nz = pos.z + vel.z * dt;
  for (const c of ground.colliders) {
    const dx = nx - c.x, dz = nz - c.z;
    const min = c.r + radius;
    const d2 = dx * dx + dz * dz;
    if (d2 < min * min && d2 > 1e-8) {
      const d = Math.sqrt(d2);
      nx = c.x + (dx / d) * min;
      nz = c.z + (dz / d) * min;
    }
  }
  if (!ground.walkable(nx, nz)) return false;
  // Slope limit: cliffs and cave walls stop you (a 1.3 rise per metre, plus a small step allowance).
  const ny = ground.heightAt(nx, nz);
  if (ny - pos.y > Math.hypot(nx - pos.x, nz - pos.z) * 1.3 + 0.06) return false;
  pos.set(nx, ny, nz);
  return true;
}

/** Rotates `angle` toward `target` (radians) with exponential smoothing. */
export function turnToward(angle: number, target: number, rate: number, dt: number): number {
  const delta = Math.atan2(Math.sin(target - angle), Math.cos(target - angle));
  return angle + delta * (1 - Math.exp(-rate * dt));
}
