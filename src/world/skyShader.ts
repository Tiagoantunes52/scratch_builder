import * as THREE from 'three';
import { sharedUniforms } from './materials';

/**
 * The sky as a function of direction. The dome draws it and the water reflects
 * it, so both always show the same sky. DayNightRig keeps the values up to date.
 */
export const skyUniforms = {
  uZenith: { value: new THREE.Color() },
  uHorizon: { value: new THREE.Color() },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color() },
  uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
  uNight: { value: 0 },
  /** Cloud colour where the sun hits, and in the shade. */
  uCloudLit: { value: new THREE.Color() },
  uCloudShade: { value: new THREE.Color() },
  /** 0 is fair weather, 1 fully overcast. */
  uCloudiness: { value: 0 },
  /** Lightning, 0..1. */
  uFlash: { value: 0 },
  /** 0..1: how much of the sun gets past the clouds at the camera. */
  uSunClear: { value: 1 },
  uTime: sharedUniforms.uTime,
};

/** GLSL: `skyGradient(dir)` without sun or clouds, `cloudCover(dir, octaves)`, `addClouds(colour, dir, octaves)`. */
export const SKY_GLSL = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uMoonDir;
  uniform float uNight;
  uniform vec3 uCloudLit;
  uniform vec3 uCloudShade;
  uniform float uCloudiness;
  uniform float uFlash;

  vec3 skyGradient(vec3 d) {
    vec3 col = mix(uHorizon, uZenith, pow(max(d.y, 0.0), 0.45));
    // Glow around the sun.
    float s = max(dot(d, uSunDir), 0.0);
    return col + uSunColor * (pow(s, 6.0) * 0.18 + pow(s, 60.0) * 0.35) * (1.0 - uNight * 0.8);
  }

  float skyHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float skyNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x), mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float cloudNoise(vec2 p, int octaves) {
    float sum = 0.0;
    float amp = 0.5;
    float total = 0.0;
    for (int i = 0; i < octaves; i++) {
      sum += skyNoise(p) * amp;
      total += amp;
      p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
      amp *= 0.5;
    }
    return sum / total;
  }
  /** Fair-weather clouds on a flat layer overhead, drifting with the trade wind. */
  vec3 addClouds(vec3 col, vec3 d, int octaves) {
    float fade = smoothstep(0.03, 0.22, d.y);
    if (fade <= 0.0) return col;
    vec2 p = d.xz / (d.y + 0.12) * 1.15 + uTime * vec2(0.0045, 0.0018);
    float n = cloudNoise(p, octaves);
    float cover = smoothstep(mix(0.52, 0.16, uCloudiness), mix(0.74, 0.42, uCloudiness), n);
    if (cover <= 0.0) return col;
    // Thinner towards the sun means that side is lit.
    float towardsSun = cloudNoise(p + normalize(uSunDir.xz + 1e-4) * 0.16, min(octaves, 3));
    float lit = clamp(0.62 + (n - towardsSun) * 2.6 - (n - 0.6) * 0.9, 0.0, 1.0);
    float s = max(dot(d, uSunDir), 0.0);
    vec3 cloud = mix(uCloudShade, uCloudLit, lit) + uSunColor * pow(s, 24.0) * 0.5 * (1.0 - cover) * (1.0 - uNight);
    cloud += vec3(0.55, 0.62, 0.8) * uFlash * (0.4 + n);
    return mix(col, cloud, cover * fade * mix(0.92, 1.0, uCloudiness));
  }
`;
