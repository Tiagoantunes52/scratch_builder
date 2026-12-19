import * as THREE from 'three';
import { SunLight } from 'three/examples/jsm/lights/SunLight.js';
import { clamp, smoothstep } from '../core/math';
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
  sunI: 0.5,
  hemiSky: '#3a5290',
  hemiGround: '#1a2030',
  hemiI: 0.62,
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
  { h: 19.4, zenith: '#0f1733', horizon: '#40335c', sun: '#a9bbff', sunI: 0.3, hemiSky: '#46507e', hemiGround: '#1e1f2a', hemiI: 0.45, tint: '#3c4466' },
  { h: 24, ...NIGHT },
];

const WHITE = new THREE.Color(1, 1, 1);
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
  varying vec3 vDir;
  ${SKY_GLSL}
  void main() {
    vec3 d = normalize(vDir);
    vec3 col = skyGradient(d);
    col = mix(col, uHorizon * 0.55, smoothstep(0.0, -0.25, d.y));
    float s = max(dot(d, uSunDir), 0.0);
    col += uSunColor * smoothstep(0.9993, 0.9997, s) * 12.0 * step(0.0, uSunDir.y + 0.03);
    float m = max(dot(d, uMoonDir), 0.0);
    col += vec3(0.85, 0.9, 1.0) * smoothstep(0.99935, 0.9997, m) * uNight * 1.5;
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
  /** Image-based lighting from an HDR photo, when one is loaded. */
  private env: { azimuth: number; scene: THREE.Scene } | null = null;

  private stars: THREE.Points;
  private key = { a: new THREE.Color(), b: new THREE.Color() };

  constructor(scene: THREE.Scene) {
    const skyMat = new THREE.ShaderMaterial({
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: skyUniforms,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1200, 32, 16), skyMat);
    dome.renderOrder = -10;
    dome.frustumCulled = false;
    this.group.add(dome);

    const starCount = 1600;
    const pos = new Float32Array(starCount * 3);
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < starCount; i++) {
      const y = rnd() * 0.95 + 0.05;
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(1 - y * y);
      pos.set([Math.cos(a) * r * 1100, y * 1100, Math.sin(a) * r * 1100], i * 3);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0xffffff, size: 1.7, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false }),
    );
    this.stars.frustumCulled = false;
    this.group.add(this.stars);
    scene.add(this.group);

    this.sun.castShadow = true;
    // Shadow-only stand-ins (cheap LODs) live on their own layer. This mask
    // counts for both cascades; without it, trees cast no shadow.
    this.sun.shadow.camera.layers.enable(SHADOW_PROXY_LAYER);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.hemi);
    scene.fog = this.fog;
  }

  /**
   * Light the scene from an HDR environment by day. It takes over most of the
   * ambient light, and is turned to keep its photographed sun where ours is.
   */
  useEnvironment(scene: THREE.Scene, envMap: THREE.Texture, sunAzimuth: number): void {
    scene.environment = envMap;
    this.env = { azimuth: sunAzimuth, scene };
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

  update(hours: number, cameraPos: THREE.Vector3): void {
    const { k0, k1, t } = this.sample(hours);
    const u = skyUniforms;
    this.mix(u.uZenith.value, k0.zenith, k1.zenith, t);
    this.mix(u.uHorizon.value, k0.horizon, k1.horizon, t);
    this.mix(this.sunColor, k0.sun, k1.sun, t);
    this.mix(this.lightTint, k0.tint, k1.tint, t);
    this.mix(this.hemi.color, k0.hemiSky, k1.hemiSky, t);
    this.mix(this.hemi.groundColor, k0.hemiGround, k1.hemiGround, t);
    this.hemi.intensity = k0.hemiI + (k1.hemiI - k0.hemiI) * t;
    if (this.env) this.hemi.intensity *= 0.35;
    this.fog.color.copy(u.uHorizon.value);

    // Sun arc: rises in the east (+x), sets in the west (-x), tilted south.
    const h = ((hours % 24) + 24) % 24;
    const a = ((h - SUNRISE) / (SUNSET - SUNRISE)) * Math.PI;
    this.sunDir.set(Math.cos(a), Math.sin(a), 0.35).normalize();
    const moonDir = this.sunDir.clone().multiplyScalar(-1);
    moonDir.y = Math.abs(moonDir.y) * 0.8 + 0.2;
    moonDir.normalize();

    this.daylight = smoothstep(-0.08, 0.25, this.sunDir.y);
    const night = 1 - this.daylight;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunColor.value.copy(this.sunColor);
    u.uMoonDir.value.copy(moonDir);
    u.uNight.value = night;
    // Clouds: white by day, the sun's colour at dusk, barely there at night.
    u.uCloudLit.value.copy(this.sunColor).lerp(WHITE, 0.35).multiplyScalar(0.04 + 1.25 * this.daylight);
    u.uCloudShade.value.copy(u.uZenith.value).lerp(u.uHorizon.value, 0.6).multiplyScalar(0.5 + 0.22 * this.daylight);
    (this.stars.material as THREE.PointsMaterial).opacity = smoothstep(0.5, 1, night) * 0.9;

    // One shadow-casting light: the sun by day, the moon by night, fading out
    // around the horizon so the switch is invisible.
    const useSun = this.sunDir.y > 0;
    this.lightDir.copy(useSun ? this.sunDir : moonDir);
    const horizonFade = smoothstep(0.0, 0.15, this.lightDir.y);
    this.sun.color.copy(this.sunColor);
    this.sun.intensity = (k0.sunI + (k1.sunI - k0.sunI) * t) * horizonFade;
    if (this.env) {
      this.sun.intensity *= 0.8;
      const s = this.env.scene;
      // Bright by day, faint and tinted by the time-of-day colour otherwise.
      s.environmentIntensity = 0.015 + 0.24 * this.daylight;
      if (this.sunDir.y > -0.1) s.environmentRotation.y = this.env.azimuth - Math.atan2(this.sunDir.z, this.sunDir.x);
    }

    // Only the direction counts: the cascades follow the camera by themselves.
    this.sun.position.copy(this.lightDir);

    this.group.position.copy(cameraPos);
  }
}
