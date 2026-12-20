import * as THREE from 'three';
import { REFLECTION_LAYER } from '../core/layers';
import { SunLight } from 'three/examples/jsm/lights/SunLight.js';
import { clamp, lerp, smoothstep } from '../core/math';
import { SHADOW_PROXY_LAYER } from './InstancedLayer';
import { SKY_GLSL, skyUniforms } from './skyShader';

interface SkyKey {
  h: number;
  zenith: string;
  horizon: string;
  sun: string;
  sunI: number;
  hemiSky: string;
  hemiGround: string;
  hemiI: number;
  tint: string;
}

const NIGHT: Omit<SkyKey, 'h'> = {
  zenith: '#040915',
  horizon: '#122038',
  sun: '#a9bbff',
  sunI: 0.95,
  hemiSky: '#3a5290',
  hemiGround: '#1a2030',
  hemiI: 0.75,
  tint: '#2d3a5c',
};
const DAY: Omit<SkyKey, 'h'> = {
  zenith: '#3b8fd8',
  horizon: '#c4e6f3',
  sun: '#fff2de',
  sunI: 2.7,
  hemiSky: '#c4e2ff',
  hemiGround: '#8c7b5c',
  hemiI: 1.0,
  tint: '#ffffff',
};

/** Colour script for a full day. Edit these to change the mood. */
const KEYS: SkyKey[] = [
  { h: 0, ...NIGHT },
  { h: 4.6, ...NIGHT },
  { h: 5.6, zenith: '#2c4370', horizon: '#e7956a', sun: '#ff9f6e', sunI: 0.9, hemiSky: '#8a98c0', hemiGround: '#5d4c44', hemiI: 0.55, tint: '#b6a7b8' },
  { h: 7.2, zenith: '#3a84cc', horizon: '#f5d2ae', sun: '#ffd9b0', sunI: 2.1, hemiSky: '#b4cfee', hemiGround: '#7d6c55', hemiI: 0.85, tint: '#f2ece6' },
  { h: 9, ...DAY },
  { h: 16.5, ...DAY },
  { h: 18.2, zenith: '#2c5694', horizon: '#ff9b5e', sun: '#ff8d4f', sunI: 1.5, hemiSky: '#c49cac', hemiGround: '#5b4a40', hemiI: 0.65, tint: '#d9b4a4' },
  { h: 19.4, zenith: '#0f1733', horizon: '#40335c', sun: '#a9bbff', sunI: 0.6, hemiSky: '#46507e', hemiGround: '#1e1f2a', hemiI: 0.45, tint: '#3c4466' },
  { h: 24, ...NIGHT },
];

/** The parts of the weather the sky shows, each 0..1. */
export interface SkyWeather {
  clouds: number;
  rain: number;
  flash: number;
}

const WHITE = new THREE.Color(1, 1, 1);
/** The ground's average colour, as the sky light sees it: sand and greenery. */
const GROUND_ALBEDO = new THREE.Color(0.34, 0.32, 0.22);
/** Only the sky dome is on this layer: it's what the sky light is made from. */
const SKY_LAYER = 4;
/** Redo the sky light when the sun has moved this far (radians), or the clouds changed this much. */
const RELIGHT_ANGLE = 0.025;
const RELIGHT_CLOUDS = 0.04;
/** How much of the dome's light reaches the scene. */
const SKY_LIGHT = 0.6;
const UP = new THREE.Vector3(0, 1, 0);
const CELESTIAL_POLE = new THREE.Vector3(0, 0.26, -1).normalize();
const SUNRISE = 5.4;
const SUNSET = 18.8;

const skyVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww;
  }
`;
const skyFragment = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uStarMap;
  uniform mat3 uStarTurn;
  uniform vec3 uGround;
  varying vec3 vDir;
  ${SKY_GLSL}
  vec3 stars(vec3 d) {
    float up = smoothstep(0.0, 0.3, d.y);
    if (up * uNight <= 0.0) return vec3(0.0);
    vec3 e = uStarTurn * d;
    vec3 c = texture2D(uStarMap, vec2(atan(e.z, e.x) / 6.2831853 + 0.5, asin(clamp(e.y, -1.0, 1.0)) / 3.14159265 + 0.5)).rgb;
    // The map holds square roots. Thicker air dims the stars near the horizon.
    return c * c * 2.2 * up * smoothstep(0.5, 1.0, uNight);
  }
  void main() {
    vec3 d = normalize(vDir);
    vec3 col = skyGradient(d);
    // Below the horizon: the sunlit ground. Only the sky light (DayNightRig.updateLight) sees it.
    col = mix(col, uGround, smoothstep(0.0, -0.12, d.y));
    col += stars(d);
    float s = max(dot(d, uSunDir), 0.0);
    col += uSunColor * smoothstep(0.9993, 0.9997, s) * 12.0 * step(0.0, uSunDir.y + 0.03);
    float m = max(dot(d, uMoonDir), 0.0);
    // The moon, with its darker seas.
    float disc = smoothstep(0.99955, 0.99965, m);
    if (disc > 0.0) {
      float seas = cloudNoise((d.xz - uMoonDir.xz) * 60.0 + 3.0, 3);
      col = mix(col, vec3(1.9, 1.95, 2.0) * (0.45 + 0.65 * smoothstep(0.3, 0.62, seas)), disc * uNight);
    }
    col += vec3(0.4, 0.5, 0.8) * pow(m, 40.0) * 0.15 * uNight;
    col = addClouds(col, d, 5);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Sky dome, stars, sun/moon light and ambient light, driven by the time of
 * day. Exposes the current lighting so water and other shaders can match.
 */
export class DayNightRig {
  readonly group = new THREE.Group();
  /** Fits two shadow cascades to the view: sharp up close, coarser further out. */
  readonly sun = new SunLight(0xffffff, 2);
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  readonly fog = new THREE.Fog(0xc4e6f3, 140, 760);

  /** Direction *towards* the sun (or moon at night) for lighting. */
  readonly lightDir = new THREE.Vector3(0, 1, 0);
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  readonly sunColor = new THREE.Color();
  readonly lightTint = new THREE.Color(1, 1, 1);
  /** 0 at night, 1 in full day. */
  daylight = 1;
  /** The sky as light from all around, made from the dome itself (see updateLight). */
  private readonly skyCube = new THREE.WebGLCubeRenderTarget(32, { type: THREE.HalfFloatType });
  private readonly skyCamera = new THREE.CubeCamera(1, 2000, this.skyCube);
  private skyLight: THREE.WebGLRenderTarget | null = null;
  private pmrem: THREE.PMREMGenerator | null = null;
  private readonly litFor = { sun: new THREE.Vector3(0, -1, 0), clouds: -1 };
  /** The cube is drawn, and waits for its blur on the next frame. */
  private blurNext = false;
  private readonly ground = { value: new THREE.Color() };

  private readonly stars = { uStarMap: { value: null as THREE.Texture | null }, uStarTurn: { value: new THREE.Matrix3() } };
  private key = { a: new THREE.Color(), b: new THREE.Color() };

  constructor(scene: THREE.Scene) {
    const skyMat = new THREE.ShaderMaterial({
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { ...skyUniforms, ...this.stars, uGround: this.ground },
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1200, 32, 16), skyMat);
    dome.renderOrder = -10;
    dome.frustumCulled = false;
    dome.layers.enable(SKY_LAYER);
    this.skyCamera.layers.set(SKY_LAYER);
    this.group.add(dome);

    scene.add(this.group);

    this.sun.castShadow = true;
    // Shadow-only stand-ins (cheap LODs) live on their own layer. This mask
    // counts for both cascades; without it, trees cast no shadow.
    this.sun.shadow.camera.layers.enable(SHADOW_PROXY_LAYER);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.hemi);
    // Light what the sea mirrors too.
    this.sun.layers.enable(REFLECTION_LAYER);
    this.hemi.layers.enable(REFLECTION_LAYER);
    scene.fog = this.fog;
  }

  /**
   * Light the scene with the sky itself: its colours, clouds and the sunlit
   * ground below the horizon, blurred into ambient light. Redone only when
   * the sun or the clouds have changed enough to notice: about every 6 s
   * while the sun moves. Drawing the cube (≈2 ms) and blurring it (≈3–4 ms)
   * happen on different frames, so neither costs a whole frame.
   */
  updateLight(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
    if (this.blurNext) {
      this.blurNext = false;
      this.blur(renderer, scene);
      return;
    }
    const clouds = skyUniforms.uCloudiness.value;
    if (this.litFor.sun.angleTo(this.sunDir) < RELIGHT_ANGLE && Math.abs(this.litFor.clouds - clouds) < RELIGHT_CLOUDS) return;
    this.litFor.sun.copy(this.sunDir);
    this.litFor.clouds = clouds;
    this.skyCamera.position.copy(this.group.position);
    this.skyCamera.update(renderer, scene);
    // The first time, straight away: the scene has no sky light yet.
    if (this.skyLight) this.blurNext = true;
    else this.blur(renderer, scene);
  }

  private blur(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
    this.pmrem ??= new THREE.PMREMGenerator(renderer);
    // Reuses its buffer (typed as a cube target, but any target works).
    this.skyLight = this.pmrem.fromCubemap(this.skyCube.texture, this.skyLight as THREE.WebGLCubeRenderTarget | null);
    scene.environment = this.skyLight.texture;
    // The dome is brighter than a real sky next to our sun; this keeps shade deep enough.
    scene.environmentIntensity = SKY_LIGHT;
  }

  /** Show the real night sky; without a map there are no stars. */
  useStars(map: THREE.Texture): void {
    map.minFilter = map.magFilter = THREE.LinearFilter;
    map.generateMipmaps = false;
    map.wrapS = THREE.RepeatWrapping;
    this.stars.uStarMap.value = map;
  }

  /** The stars turn about the celestial pole, which stands low in the north (-z) over a tropical island. */
  private turnStars(hours: number): void {
    const toPole = new THREE.Quaternion().setFromUnitVectors(CELESTIAL_POLE, UP);
    const spin = new THREE.Quaternion().setFromAxisAngle(UP, (hours / 24) * Math.PI * 2);
    this.stars.uStarTurn.value.setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(spin.multiply(toPole)));
  }

  private sample(hours: number) {
    const h = ((hours % 24) + 24) % 24;
    let i = 0;
    while (i < KEYS.length - 2 && KEYS[i + 1].h <= h) i++;
    const k0 = KEYS[i];
    const k1 = KEYS[i + 1];
    return { k0, k1, t: clamp((h - k0.h) / (k1.h - k0.h), 0, 1) };
  }

  private mix(out: THREE.Color, a: string, b: string, t: number) {
    return out.copy(this.key.a.set(a)).lerp(this.key.b.set(b), t);
  }

  setShadowQuality(mapSize: number, distance: number): void {
    this.sun.shadow.mapSize.set(mapSize, mapSize);
    this.sun.shadow.camera.far = distance;
  }

  update(hours: number, cameraPos: THREE.Vector3, weather: SkyWeather = { clouds: 0, rain: 0, flash: 0 }): void {
    const { k0, k1, t } = this.sample(hours);
    const u = skyUniforms;
    this.mix(u.uZenith.value, k0.zenith, k1.zenith, t);
    this.mix(u.uHorizon.value, k0.horizon, k1.horizon, t);
    this.mix(this.sunColor, k0.sun, k1.sun, t);
    this.mix(this.lightTint, k0.tint, k1.tint, t);
    this.mix(this.hemi.color, k0.hemiSky, k1.hemiSky, t);
    this.mix(this.hemi.groundColor, k0.hemiGround, k1.hemiGround, t);
    this.hemi.intensity = k0.hemiI + (k1.hemiI - k0.hemiI) * t;
    // Bad weather: grey sky, less sun, and rain that hides the distance.
    const { clouds, rain, flash } = weather;
    for (const [c, dim] of [[u.uZenith.value, 0.45], [u.uHorizon.value, 0.52], [this.hemi.color, 0.95]] as const) {
      const grey = (c.r * 0.21 + c.g * 0.72 + c.b * 0.07) * (1 - (1 - dim) * rain);
      c.lerp(this.key.a.setRGB(grey * 0.93, grey * 0.99, grey * 1.08), clouds * 0.82);
    }
    this.lightTint.multiplyScalar(1 - 0.38 * clouds);
    // Clouds spread the sunlight they block over the whole sky.
    this.hemi.intensity = this.hemi.intensity * (1 + 2.4 * clouds) + flash * 2.2;
    this.fog.near = lerp(140, 18, rain);
    this.fog.far = lerp(760, 300, rain);
    u.uCloudiness.value = clouds;
    u.uFlash.value = flash;
    this.fog.color.copy(u.uHorizon.value);

    // Sun arc: rises in the east (+x), sets in the west (-x), tilted south.
    const h = ((hours % 24) + 24) % 24;
    const a = ((h - SUNRISE) / (SUNSET - SUNRISE)) * Math.PI;
    this.sunDir.set(Math.cos(a), Math.sin(a), 0.35).normalize();
    const moonDir = this.sunDir.clone().multiplyScalar(-1);
    moonDir.y = Math.abs(moonDir.y) * 0.8 + 0.2;
    moonDir.normalize();

    this.daylight = smoothstep(-0.08, 0.25, this.sunDir.y);
    // By day the sky light does this; at night, with only stars to give it, this light takes over.
    this.hemi.intensity *= 1 - this.daylight;
    // What the sky light sees below the horizon: ground lit by the sun and the sky.
    const sunUp = Math.max(0, this.sunDir.y) * (k0.sunI + (k1.sunI - k0.sunI) * t) * (1 - 0.7 * clouds);
    this.ground.value.copy(this.sunColor).multiplyScalar(sunUp / Math.PI).add(this.key.b.copy(u.uZenith.value).lerp(u.uHorizon.value, 0.5).multiplyScalar(0.8)).multiply(GROUND_ALBEDO);
    const night = 1 - this.daylight;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunColor.value.copy(this.sunColor);
    u.uMoonDir.value.copy(moonDir);
    u.uNight.value = night;
    // Clouds: white by day, the sun's colour at dusk, barely there at night.
    u.uCloudLit.value.copy(this.sunColor).lerp(WHITE, 0.35).multiplyScalar(0.04 + 1.25 * this.daylight);
    u.uCloudShade.value.copy(u.uZenith.value).lerp(u.uHorizon.value, 0.6).multiplyScalar(0.5 + 0.22 * this.daylight);
    u.uCloudLit.value.lerp(u.uHorizon.value, clouds * 0.75).multiplyScalar(1 - 0.2 * rain);
    this.turnStars(h);

    // One shadow-casting light: the sun by day, the moon by night, fading out
    // around the horizon so the switch is invisible.
    const useSun = this.sunDir.y > 0;
    this.lightDir.copy(useSun ? this.sunDir : moonDir);
    const horizonFade = smoothstep(0.0, 0.15, this.lightDir.y);
    this.sun.color.copy(this.sunColor);
    this.sun.intensity = (k0.sunI + (k1.sunI - k0.sunI) * t) * horizonFade;
    this.sun.intensity *= 1.05;

    // Only the direction counts: the cascades follow the camera by themselves.
    this.sun.position.copy(this.lightDir);

    this.group.position.copy(cameraPos);
  }
}
