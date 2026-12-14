import * as THREE from 'three';
import type { AsciiRenderer } from './ascii';
import type { Sfx } from './audio';
import { shared } from './gvMaterial';
import type { World } from './world';

type RGB = [number, number, number];

/** One look of the sky and light; the clock blends between neighbouring keys. */
interface Key {
  hour: number;
  zenith: RGB;
  horizon: RGB;
  /** Colour of the directional light (sun, or moon at night). */
  light: RGB;
  cloud: RGB;
  hemiSky: RGB;
  hemiGround: RGB;
  hemi: number;
  fog: RGB;
  fogNear: number;
  fogFar: number;
  exposure: number;
  /** 0 by day, 1 at night: stars, moon, the player's lantern. */
  night: number;
}

const NIGHT: Omit<Key, 'hour'> = {
  zenith: [0.01, 0.015, 0.05], horizon: [0.05, 0.06, 0.12], light: [0.45, 0.55, 0.9], cloud: [0.05, 0.06, 0.09],
  hemiSky: [0.1, 0.13, 0.26], hemiGround: [0.03, 0.03, 0.04], hemi: 0.9,
  fog: [0.03, 0.04, 0.07], fogNear: 20, fogFar: 110, exposure: 1.85, night: 1,
};

const KEYS: Key[] = [
  { hour: 0, ...NIGHT },
  { hour: 5, zenith: [0.03, 0.04, 0.12], horizon: [0.25, 0.15, 0.2], light: [0.5, 0.5, 0.8], cloud: [0.12, 0.1, 0.14],
    hemiSky: [0.15, 0.16, 0.3], hemiGround: [0.05, 0.04, 0.04], hemi: 1.0, fog: [0.12, 0.1, 0.14], fogNear: 25, fogFar: 120, exposure: 1.9, night: 0.6 },
  { hour: 6.5, zenith: [0.12, 0.18, 0.38], horizon: [0.95, 0.5, 0.3], light: [1.0, 0.6, 0.35], cloud: [0.6, 0.38, 0.35],
    hemiSky: [0.35, 0.35, 0.5], hemiGround: [0.15, 0.1, 0.06], hemi: 1.1, fog: [0.45, 0.3, 0.25], fogNear: 30, fogFar: 130, exposure: 1.6, night: 0 },
  { hour: 9, zenith: [0.12, 0.3, 0.7], horizon: [0.6, 0.7, 0.85], light: [1.0, 0.92, 0.8], cloud: [0.75, 0.78, 0.85],
    hemiSky: [0.4, 0.5, 0.75], hemiGround: [0.2, 0.15, 0.08], hemi: 1.3, fog: [0.45, 0.52, 0.62], fogNear: 40, fogFar: 160, exposure: 1.25, night: 0 },
  { hour: 13, zenith: [0.1, 0.28, 0.72], horizon: [0.65, 0.75, 0.9], light: [1.0, 0.97, 0.9], cloud: [0.85, 0.87, 0.92],
    hemiSky: [0.42, 0.52, 0.78], hemiGround: [0.22, 0.17, 0.09], hemi: 1.3, fog: [0.5, 0.58, 0.68], fogNear: 40, fogFar: 170, exposure: 1.15, night: 0 },
  // The golden-hour look the renderer was first tuned on.
  { hour: 17.5, zenith: [0.06, 0.1, 0.26], horizon: [0.85, 0.5, 0.3], light: [1.0, 0.72, 0.45], cloud: [0.55, 0.36, 0.32],
    hemiSky: [0.32, 0.38, 0.62], hemiGround: [0.12, 0.08, 0.04], hemi: 1.2, fog: [0.22, 0.16, 0.17], fogNear: 35, fogFar: 140, exposure: 1.5, night: 0 },
  { hour: 19, zenith: [0.04, 0.05, 0.15], horizon: [0.6, 0.25, 0.2], light: [1.0, 0.45, 0.25], cloud: [0.3, 0.15, 0.17],
    hemiSky: [0.2, 0.2, 0.38], hemiGround: [0.07, 0.05, 0.04], hemi: 1.0, fog: [0.15, 0.09, 0.12], fogNear: 28, fogFar: 120, exposure: 1.8, night: 0.2 },
  { hour: 20.5, ...NIGHT, night: 0.9, exposure: 1.8 },
  { hour: 24, ...NIGHT },
];

const RAIN_GREY = new THREE.Color(0.32, 0.34, 0.38);
/** Sunrise direction (east-south-east); noon crosses the south so the south-facing cliff catches midday light. */
const EAST = new THREE.Vector3(0.8, 0, 0.6);
const NOON = new THREE.Vector3(0.6 * 0.45, 0.9, 0.8 * 0.45);

export interface EnvOptions {
  /** Starting hour, 0–24. */
  time: number;
  /** Fixed rain amount 0–1; omit for automatic weather. */
  rain?: number;
  /** Real seconds per in-game day. */
  dayLength?: number;
}

/** Clock and weather: sun/moon, sky, fog, exposure, lantern, rain amount, lightning. */
export class Environment {
  time: number;
  rain = 0;
  rainTarget = 0;
  wetness = 0;
  autoWeather: boolean;
  readonly sunDir = new THREE.Vector3();
  readonly lightDir = new THREE.Vector3();
  night = 0;

  private readonly dayLength: number;
  private weatherTimer = 40 + Math.random() * 60;
  private boltTimer = 6;
  private lightning = 0;
  private readonly c = new THREE.Color();

  constructor(o: EnvOptions) {
    this.time = o.time;
    this.dayLength = o.dayLength ?? 720;
    this.autoWeather = o.rain === undefined;
    this.rain = this.rainTarget = this.wetness = o.rain ?? 0;
  }

  advanceHours(h: number): void {
    this.time = (this.time + h + 24) % 24;
  }

  toggleRain(): void {
    this.autoWeather = false;
    this.rainTarget = this.rainTarget > 0.5 ? 0 : 1;
  }

  update(dt: number, world: World, ascii: AsciiRenderer, lantern: THREE.PointLight, sfx: Sfx): void {
    this.time = (this.time + (dt * 24) / this.dayLength) % 24;
    this.updateWeather(dt, sfx);
    const r = this.rain;

    // Sun on an arc from EAST (6h) over NOON to −EAST (18h); the moon takes the opposite side.
    const theta = ((this.time - 6) / 12) * Math.PI;
    this.sunDir.copy(EAST).multiplyScalar(Math.cos(theta)).addScaledVector(NOON, Math.sin(theta)).normalize();
    const moonDir = shared.uMoonDir.value.copy(this.sunDir).negate();
    moonDir.y = Math.abs(moonDir.y) * 0.8 + 0.15;
    moonDir.normalize();
    const sunUp = THREE.MathUtils.smoothstep(this.sunDir.y, -0.05, 0.12);
    const moonUp = THREE.MathUtils.smoothstep(-this.sunDir.y, 0.0, 0.15);
    this.lightDir.copy(sunUp >= moonUp ? this.sunDir : moonDir);

    const k = sample(this.time);
    this.night = k.night;
    // Rain greys colours toward an overcast tone that is darker at night.
    const overcast = this.c.copy(RAIN_GREY).multiplyScalar(0.3 + (1 - k.night) * 0.7);
    const set = (target: THREE.Color, rgb: RGB, grey = r * 0.6) => target.setRGB(...rgb).lerp(overcast, grey);

    set(shared.uSkyZenith.value, k.zenith);
    set(shared.uSkyHorizon.value, k.horizon);
    set(shared.uCloudColor.value, k.cloud, r * 0.8);
    shared.uSunColor.value.setRGB(...k.light);
    shared.uSunDir.value.copy(this.sunDir);
    shared.uNight.value = k.night;
    shared.uRain.value = r;
    shared.uWetness.value = this.wetness;
    shared.uLightning.value = this.lightning;
    // Storms push harder; the wind field scrolls by the integrated phase so speed changes never jump.
    const windStrength = 1 + r * 1.2;
    shared.uWind.value.set(1, 0.35).multiplyScalar(windStrength);
    shared.uWindPhase.value.addScaledVector(shared.uWind.value, dt * 0.6);

    const light = world.sun;
    light.color.setRGB(...k.light);
    light.intensity = (sunUp * 3.8 + moonUp * 0.9) * (1 - r * 0.7);
    world.hemi.color.setRGB(...k.hemiSky).lerp(RAIN_GREY, r * 0.5);
    world.hemi.groundColor.setRGB(...k.hemiGround);
    world.hemi.intensity = k.hemi * (1 + r * 0.25) + this.lightning * 6;
    set(world.fog.color, k.fog);
    world.fog.near = k.fogNear * (1 - r * 0.5);
    world.fog.far = k.fogFar * (1 - r * 0.45);
    ascii.exposure = k.exposure * (1 + r * 0.15);
    lantern.intensity = k.night * 14;
  }

  private updateWeather(dt: number, sfx: Sfx): void {
    if (this.autoWeather) {
      this.weatherTimer -= dt;
      if (this.weatherTimer <= 0) {
        const raining = this.rainTarget > 0;
        this.rainTarget = raining ? 0 : 0.6 + Math.random() * 0.4;
        this.weatherTimer = raining ? 90 + Math.random() * 110 : 60 + Math.random() * 60;
      }
    }
    const step = dt * 0.08; // about 12 s to fully start or stop
    this.rain += THREE.MathUtils.clamp(this.rainTarget - this.rain, -step, step);
    // Ground soaks quickly and dries slowly.
    this.wetness = THREE.MathUtils.clamp(this.wetness + (this.rain > 0.2 ? dt * 0.1 : -dt * 0.012), 0, 1);

    // Lightning in heavy rain: a double flicker, thunder after the light.
    this.lightning = Math.max(0, this.lightning - dt * 5);
    if (this.rain > 0.7) {
      this.boltTimer -= dt;
      if (this.boltTimer <= 0) {
        this.boltTimer = 8 + Math.random() * 17;
        this.lightning = 1;
        setTimeout(() => (this.lightning = 0.7), 120);
        sfx.thunder(0.4 + Math.random() * 2);
      }
    }
  }
}

function sample(hour: number): Key {
  let i = 0;
  while (KEYS[i + 1].hour <= hour) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = THREE.MathUtils.smoothstep(hour, a.hour, b.hour);
  const mix = (x: RGB, y: RGB): RGB => [x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t];
  const lerp = (x: number, y: number) => x + (y - x) * t;
  return {
    hour,
    zenith: mix(a.zenith, b.zenith), horizon: mix(a.horizon, b.horizon), light: mix(a.light, b.light), cloud: mix(a.cloud, b.cloud),
    hemiSky: mix(a.hemiSky, b.hemiSky), hemiGround: mix(a.hemiGround, b.hemiGround), hemi: lerp(a.hemi, b.hemi),
    fog: mix(a.fog, b.fog), fogNear: lerp(a.fogNear, b.fogNear), fogFar: lerp(a.fogFar, b.fogFar),
    exposure: lerp(a.exposure, b.exposure), night: lerp(a.night, b.night),
  };
}
