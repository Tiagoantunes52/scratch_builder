import * as THREE from 'three';
import { createRng } from '../core/rng';
import type { HeightField } from './HeightField';
import { applyGroundLight } from './groundLight';
import { sharedUniforms } from './materials';

/** One square of grass that travels with the camera. */
interface PatchSpec {
  /** Side in metres. */
  size: number;
  tufts: number;
  bladesPerTuft: number;
  /** Bends per blade: 2 is a smooth curve, 1 a single triangle for the distance. */
  segments: 1 | 2;
  /** Half a blade's width at the root, and how far a tuft spreads, in metres. */
  width: number;
  spread: number;
  height: number;
}

/** Dense, fine grass where you stand; sparser, broader tufts further out. */
const PATCHES: PatchSpec[] = [
  { size: 30, tufts: 32000, bladesPerTuft: 6, segments: 2, width: 0.0065, spread: 0.12, height: 0.27 },
  { size: 100, tufts: 32000, bladesPerTuft: 6, segments: 1, width: 0.02, spread: 0.3, height: 0.3 },
];

/** How far in front of the camera a patch is centred, as a share of its size. Under 0.36, where it starts to fade. */
const AHEAD = 0.3;

/** Bare spots the shader handles at once: the ones nearest the camera. */
const MAX_CLEARED = 8;

export interface ClearedSpot {
  x: number;
  z: number;
  radius: number;
  /** Only bigger plants are gone, as under a raised floor. */
  keepGrass?: boolean;
}

/** Grass grows sparser on the shaded jungle floor. */
const JUNGLE_COVER = 0.5;

/**
 * Ground colour (RGB) and how thickly grass grows there (A), one texel per
 * terrain vertex. `layers` holds the terrain's sand, rock, soil, grass weights.
 */
export function grassCoverData(colors: ArrayLike<number>, layers: ArrayLike<number>, bank: ArrayLike<number>): Float32Array {
  const count = bank.length;
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const cover = (layers[i * 4 + 3] + layers[i * 4 + 2] * JUNGLE_COVER) * (1 - bank[i]);
    out.set([colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2], Math.max(0, Math.min(1, cover))], i * 4);
  }
  return out;
}

function coverTexture(hf: HeightField, terrain: THREE.BufferGeometry): THREE.DataTexture {
  const attr = (name: string) => terrain.getAttribute(name).array;
  const data = Uint16Array.from(grassCoverData(attr('color'), attr('aLayers'), attr('aBank')), (v) => THREE.DataUtils.toHalfFloat(v));
  const tex = new THREE.DataTexture(data, hf.verts, hf.verts, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** A tuft's blades. position = (side -1..1, height 0..1, 0); aBlade = (root x, root z, facing, lean). */
function tuftGeometry(spec: PatchSpec, seed: number): THREE.InstancedBufferGeometry {
  const rng = createRng(seed);
  const pos: number[] = [];
  const blade: number[] = [];
  const index: number[] = [];
  for (let b = 0; b < spec.bladesPerTuft; b++) {
    const a = rng() * Math.PI * 2;
    const d = Math.sqrt(rng()) * spec.spread;
    const attrs = [Math.cos(a) * d, Math.sin(a) * d, rng() * Math.PI * 2, 0.15 + rng() * 0.5];
    const first = pos.length / 3;
    for (let s = 0; s < spec.segments; s++) {
      const t = s / spec.segments;
      pos.push(-1, t, 0, 1, t, 0);
      blade.push(...attrs, ...attrs);
      const v = first + s * 2;
      if (s < spec.segments - 1) index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      else index.push(v, v + 1, v + 2);
    }
    pos.push(0, 1, 0);
    blade.push(...attrs);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // The shader works out the real normals; without this attribute three.js would switch to flat shading.
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
  geo.setAttribute('aBlade', new THREE.Float32BufferAttribute(blade, 4));
  geo.setIndex(index);
  // Random spots in the square. Any first part of the list is spread evenly, so drawing fewer just thins the grass.
  const spots = new Float32Array(spec.tufts * 4);
  for (let i = 0; i < spec.tufts; i++) spots.set([rng() * spec.size, rng() * spec.size, rng(), rng()], i * 4);
  geo.setAttribute('aSpot', new THREE.InstancedBufferAttribute(spots, 4));
  return geo;
}

const VERTEX_HEAD = /* glsl */ `
  #include <common>
  #define MAX_CLEARED ${MAX_CLEARED}
  attribute vec4 aBlade;
  attribute vec4 aSpot;
  uniform sampler2D uHeightTex;
  uniform sampler2D uCoverTex;
  uniform vec3 uField; // half size, cell, vertices per side
  uniform vec2 uCentre;
  uniform vec2 uHoleCentre;
  uniform vec3 uCleared[MAX_CLEARED]; // x, z, radius
  uniform vec4 uPatch; // size, blade width, height, size of the finer patch inside this one
  uniform float uTime;
  uniform float uGale;
  uniform vec3 uOccluderTarget;
  varying vec3 vGrassColor;
  varying float vTip;
  vec2 fieldUv(vec2 xz) { return ((xz + uField.x) / uField.y + 0.5) / uField.z; }
`;

/** Places the blade in the world, in one go with its normal. */
const VERTEX_NORMAL = /* glsl */ `
  // The same spots repeat every uPatch.x metres; pick the copy nearest the centre.
  vec2 spot = uCentre + mod(aSpot.xy - uCentre + uPatch.x * 0.5, uPatch.x) - uPatch.x * 0.5;
  vec2 uv = fieldUv(spot);
  vec4 cover = texture2D(uCoverTex, uv);
  float fromCentre = distance(spot, uCentre);
  float grow = smoothstep(aSpot.z * 0.75, aSpot.z * 0.75 + 0.25, cover.a) * step(0.02, cover.a);
  grow *= 1.0 - smoothstep(uPatch.x * 0.36, uPatch.x * 0.5, fromCentre + aSpot.w * uPatch.x * 0.06);
  // Fade in exactly where the finer patch fades out.
  if (uPatch.w > 0.0) grow *= smoothstep(uPatch.w * 0.36, uPatch.w * 0.5, distance(spot, uHoleCentre));
  for (int i = 0; i < MAX_CLEARED; i++) grow *= smoothstep(uCleared[i].z * 0.8, uCleared[i].z + 0.001, distance(spot, uCleared[i].xy));
  float bladeH = uPatch.z * grow * (0.55 + 0.9 * aSpot.w) * (0.75 + 0.5 * fract(aBlade.z * 3.7));

  float turn = aBlade.z + aSpot.z * 6.2832;
  vec2 face = vec2(cos(turn), sin(turn));
  vec2 root = spot + mat2(face.x, face.y, -face.y, face.x) * aBlade.xy;
  vec2 rootUv = fieldUv(root);
  float ground = texture2D(uHeightTex, rootUv).r;
  float texel = 1.0 / uField.z;
  vec3 up = normalize(vec3(
    ground - texture2D(uHeightTex, rootUv + vec2(texel, 0.0)).r,
    uField.y,
    ground - texture2D(uHeightTex, rootUv + vec2(0.0, texel)).r));

  float t = position.y;
  // Gusts roll across the field; each blade also trembles a little.
  float gust = sin(uTime * 1.3 + root.x * 0.21 + root.y * 0.13) * 0.5 + sin(uTime * 0.7 - root.x * 0.07 + root.y * 0.19) * 0.5;
  vec2 bend = face * aBlade.w + vec2(0.86, 0.5) * (0.16 + 0.2 * gust) * uGale + face * sin(uTime * 4.0 + aSpot.w * 40.0) * 0.03;
  // Blades part around the player's feet.
  vec2 away = root - uOccluderTarget.xz;
  float near = (1.0 - smoothstep(0.15, 0.75, length(away))) * step(abs(uOccluderTarget.y - 1.1 - ground), 0.8);
  bend += normalize(away + 1e-4) * near * 1.3;
  float flatten = 1.0 / sqrt(1.0 + dot(bend, bend) * t * t);

  vec2 side = vec2(-face.y, face.x) * position.x * uPatch.y * (1.0 - t) * step(0.001, grow);
  vec3 grassPos = vec3(root.x, ground - 0.03, root.y);
  grassPos.xz += side + bend * t * t * bladeH;
  grassPos.y += t * bladeH * flatten;

  // Lit mostly like the ground it stands on, so the field reads as one surface.
  vec3 objectNormal = normalize(up + vec3(face.x, 0.0, face.y) * 0.25);
  vTip = t;
  vec3 tint = mix(vec3(0.82, 0.95, 0.8), vec3(1.25, 1.12, 0.85), fract(aSpot.z * 7.3 + aBlade.z));
  vGrassColor = cover.rgb * tint * mix(0.5, 1.3, t);
`;

const FRAGMENT_LIGHT = /* glsl */ `
  #include <lights_lambert_pars_fragment>
  // Sunlight through the blades, strongest towards the tips and against the light.
  void RE_Direct_Grass(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight) {
    RE_Direct_Lambert(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
    float through = pow(saturate(dot(-geometryViewDir, directLight.direction)), 4.0) * vTip * 0.9;
    reflectedLight.directDiffuse += through * directLight.color * BRDF_Lambert(material.diffuseColor) * vec3(1.2, 1.2, 0.5);
  }
  #undef RE_Direct
  #define RE_Direct RE_Direct_Grass
`;

/**
 * Grass around the camera. Every blade is placed by the vertex shader from the
 * terrain's height and cover textures, so it costs no CPU time and nothing has
 * to be stored for the island. Purely visual: no collisions, nothing saved.
 */
export class GrassField {
  readonly group = new THREE.Group();
  private readonly patches: Array<{ spec: PatchSpec; geometry: THREE.InstancedBufferGeometry; centre: THREE.Vector2 }> = [];
  private readonly forward = new THREE.Vector3();
  private readonly cleared = Array.from({ length: MAX_CLEARED }, () => new THREE.Vector3());

  constructor(hf: HeightField, heightTex: THREE.Texture, terrain: THREE.BufferGeometry) {
    this.group.name = 'grass-field';
    const cover = coverTexture(hf, terrain);
    PATCHES.forEach((spec, i) => {
      const geometry = tuftGeometry(spec, 9100 + i);
      const centre = new THREE.Vector2();
      const inner = i > 0 ? PATCHES[i - 1].size : 0;
      const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
      material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, {
          uHeightTex: { value: heightTex },
          uCoverTex: { value: cover },
          uField: { value: new THREE.Vector3(hf.half, hf.cell, hf.verts) },
          uCentre: { value: centre },
          uHoleCentre: { value: i > 0 ? this.patches[i - 1].centre : centre },
          uPatch: { value: new THREE.Vector4(spec.size, spec.width, spec.height, inner) },
          uCleared: { value: this.cleared },
          uTime: sharedUniforms.uTime,
          uGale: sharedUniforms.uGale,
          uOccluderTarget: sharedUniforms.uOccluderTarget,
        });
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', VERTEX_HEAD)
          .replace('#include <beginnormal_vertex>', VERTEX_NORMAL)
          .replace('#include <begin_vertex>', 'vec3 transformed = grassPos;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vGrassColor;\nvarying float vTip;')
          .replace('#include <color_fragment>', 'diffuseColor.rgb = vGrassColor;')
          // Both sides of a blade are lit alike.
          .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')
          .replace('#include <lights_lambert_pars_fragment>', FRAGMENT_LIGHT);
        applyGroundLight(shader, true);
      };
      material.customProgramCacheKey = () => 'grass';
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false; // the shader moves it
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.patches.push({ spec, geometry, centre });
    });
  }

  /** 0..1: how much of the full field to draw. */
  setDensity(density: number): void {
    for (const p of this.patches) p.geometry.instanceCount = Math.round(p.spec.tufts * density);
    this.group.visible = density > 0;
  }

  /** Centre the grass ahead of the camera: what's behind it would be wasted. */
  update(camera: THREE.Camera, cleared: Iterable<ClearedSpot> = []): void {
    const { x, z } = camera.position;
    const nearest = [...cleared].filter((c) => !c.keepGrass).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    this.cleared.forEach((v, i) => (nearest[i] ? v.set(nearest[i].x, nearest[i].z, nearest[i].radius) : v.set(0, 0, 0)));
    camera.getWorldDirection(this.forward).setY(0);
    if (this.forward.lengthSq() > 1e-6) this.forward.normalize();
    for (const { spec, centre } of this.patches) {
      const ahead = spec.size * AHEAD;
      centre.set(camera.position.x + this.forward.x * ahead, camera.position.z + this.forward.z * ahead);
    }
  }
}
