import * as THREE from 'three';
import { drawAsOverlay } from '../core/layers';
import { createRng } from '../core/rng';
import type { HeightField } from './HeightField';
import { sharedUniforms } from './materials';
import { skyUniforms } from './skyShader';
import { createHeightTexture } from './Water';

/** A square that keeps rain out, at the height `y`. */
export interface RoofSpot {
  x: number;
  y: number;
  z: number;
  half: number;
}

const DROPS = 12000;
const SPLASHES = 2600;
/** Side of the box of rain around the camera, in metres. */
const BOX = 26;
const MAX_ROOFS = 8;

const COMMON = /* glsl */ `
  #define MAX_ROOFS ${MAX_ROOFS}
  attribute vec4 aSeed;
  uniform float uTime;
  uniform vec2 uWind;
  uniform float uWaterLevel;
  uniform sampler2D uHeightTex;
  uniform vec3 uField; // half size, cell, vertices per side
  uniform vec4 uRoofs[MAX_ROOFS]; // x, y, z, half size
  varying vec2 vUv;
  varying float vAlpha;
  float surfaceAt(vec2 xz) {
    vec2 uv = ((xz + uField.x) / uField.y + 0.5) / uField.z;
    return max(texture2D(uHeightTex, uv).r, uWaterLevel);
  }
  bool sheltered(vec3 p) {
    for (int i = 0; i < MAX_ROOFS; i++) {
      vec2 d = abs(p.xz - uRoofs[i].xz);
      if (max(d.x, d.y) < uRoofs[i].w && p.y < uRoofs[i].y) return true;
    }
    return false;
  }
`;

const dropVertex = /* glsl */ `
  ${COMMON}
  void main() {
    vUv = uv;
    vec3 fall = vec3(uWind.x, -(8.5 + 2.5 * aSeed.w), uWind.y);
    // Every drop repeats each ${BOX} m; draw the copy nearest the camera.
    vec3 p = aSeed.xyz * ${BOX.toFixed(1)} + fall * uTime;
    p = cameraPosition + mod(p - cameraPosition + ${(BOX / 2).toFixed(1)}, ${BOX.toFixed(1)}) - ${(BOX / 2).toFixed(1)};
    vec3 toCamera = cameraPosition - p;
    float dist = length(toCamera);
    vec3 along = normalize(fall);
    vec3 side = normalize(cross(along, toCamera));
    // Never thinner than about a pixel, but fainter instead.
    float width = max(0.0035, dist * 0.0007);
    vAlpha = 0.42 * (0.0035 / width * 0.5 + 0.5) * smoothstep(0.6, 2.0, dist) * (1.0 - smoothstep(${(BOX * 0.36).toFixed(1)}, ${(BOX * 0.5).toFixed(1)}, dist));
    if (p.y < surfaceAt(p.xz) || sheltered(p)) vAlpha = 0.0;
    p += along * position.y * 0.42 + side * position.x * width * 2.0;
    gl_Position = vAlpha > 0.0 ? projectionMatrix * viewMatrix * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const splashVertex = /* glsl */ `
  ${COMMON}
  varying float vAge;
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  void main() {
    vUv = uv;
    float life = uTime / 0.4 + aSeed.w;
    vAge = fract(life);
    float turn = mod(floor(life), 997.0);
    // Each one moves somewhere new when it's done.
    vec2 spot = vec2(hash(vec2(turn, aSeed.x * 800.0)), hash(vec2(turn + 51.0, aSeed.y * 800.0))) * 20.0;
    vec2 xz = cameraPosition.xz + mod(spot - cameraPosition.xz + 10.0, 20.0) - 10.0;
    vec3 p = vec3(xz.x, surfaceAt(xz) + 0.015, xz.y);
    vAlpha = 0.5 * (1.0 - vAge) * (1.0 - smoothstep(6.0, 10.0, distance(xz, cameraPosition.xz)));
    if (sheltered(p + vec3(0.0, 0.1, 0.0))) vAlpha = 0.0;
    p.xz += position.xy * (0.03 + 0.13 * vAge);
    gl_Position = vAlpha > 0.0 ? projectionMatrix * viewMatrix * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const dropFragment = /* glsl */ `
  uniform vec3 uHorizon;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    float edge = sin(vUv.x * 3.14159) * sin(vUv.y * 3.14159);
    gl_FragColor = vec4(uHorizon * 1.25 + 0.015, vAlpha * edge);
  }
`;

const splashFragment = /* glsl */ `
  uniform vec3 uHorizon;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vAge;
  void main() {
    float r = length(vUv - 0.5) * 2.0;
    float ring = smoothstep(0.5, 0.8, r) * (1.0 - smoothstep(0.8, 1.0, r));
    float drop = (1.0 - smoothstep(0.0, 0.35, r)) * (1.0 - smoothstep(0.0, 0.3, vAge));
    gl_FragColor = vec4(uHorizon * 1.3 + 0.015, vAlpha * max(ring, drop));
  }
`;

function quads(count: number, seed: number): THREE.InstancedBufferGeometry {
  const plane = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = plane.index;
  geo.setAttribute('position', plane.getAttribute('position'));
  geo.setAttribute('uv', plane.getAttribute('uv'));
  const rng = createRng(seed);
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(Float32Array.from({ length: count * 4 }, rng), 4));
  return geo;
}

/** Falling rain and its splashes around the camera, placed entirely by the GPU. */
export class Rain {
  readonly group = new THREE.Group();
  private readonly drops: THREE.InstancedBufferGeometry;
  private readonly splashes: THREE.InstancedBufferGeometry;
  private readonly roofs = Array.from({ length: MAX_ROOFS }, () => new THREE.Vector4());
  private readonly wind = new THREE.Vector2();
  private readonly waterLevel = { value: 0 };

  constructor(hf: HeightField) {
    const uniforms = {
      uTime: sharedUniforms.uTime,
      uHorizon: skyUniforms.uHorizon,
      uWind: { value: this.wind },
      uWaterLevel: this.waterLevel,
      uHeightTex: { value: createHeightTexture(hf) },
      uField: { value: new THREE.Vector3(hf.half, hf.cell, hf.verts) },
      uRoofs: { value: this.roofs },
    };
    const mesh = (geometry: THREE.BufferGeometry, vertexShader: string, fragmentShader: string) => {
      const m = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      m.frustumCulled = false;
      m.renderOrder = 3; // over the water
      drawAsOverlay(m);
      this.group.add(m);
    };
    this.drops = quads(DROPS, 41);
    this.splashes = quads(SPLASHES, 43);
    mesh(this.drops, dropVertex, dropFragment);
    mesh(this.splashes, splashVertex, splashFragment);
    this.group.name = 'rain';
    this.group.visible = false;
  }

  update(camera: THREE.Camera, amount: number, storm: number, waterLevel: number, roofs: RoofSpot[]): void {
    this.group.visible = amount > 0.01;
    if (!this.group.visible) return;
    this.drops.instanceCount = Math.ceil(DROPS * amount);
    this.splashes.instanceCount = Math.ceil(SPLASHES * amount);
    this.wind.set(0.86, 0.5).multiplyScalar(0.8 + storm * 3.6);
    this.waterLevel.value = waterLevel;
    const { x, z } = camera.position;
    const near = [...roofs].sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    this.roofs.forEach((v, i) => (near[i] ? v.set(near[i].x, near[i].y, near[i].z, near[i].half) : v.set(0, -1e3, 0, 0)));
  }
}
