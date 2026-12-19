import * as THREE from 'three';
import type { HeightField } from './HeightField';
import { sharedUniforms } from './materials';
import { MAX_WAVE_HEIGHT, WAVE_GRAVITY, WAVES } from './waves';

export interface WaterColors {
  shallow: THREE.ColorRepresentation;
  mid: THREE.ColorRepresentation;
  deep: THREE.ColorRepresentation;
}

export interface WaterUniforms {
  uWaterLevel: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uLightTint: { value: THREE.Color };
  /** World XZ the water grid is centred on (follows the camera). */
  uGridOrigin: { value: THREE.Vector2 };
}

/** Terrain heights as a half-float texture so the water shader knows the depth everywhere. */
export function createHeightTexture(hf: HeightField): THREE.DataTexture {
  const data = new Uint16Array(hf.heights.length);
  for (let i = 0; i < hf.heights.length; i++) data[i] = THREE.DataUtils.toHalfFloat(hf.heights[i]);
  const tex = new THREE.DataTexture(data, hf.verts, hf.verts, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * A disc of rings around the origin, fine in the middle and coarse at the
 * horizon. The shader moves it with the camera, so waves always have detail
 * where you look and the sea still reaches the skyline.
 */
export function createOceanGrid(radius = 2600, segments = 256, innerStep = 0.32, growth = 1.034): THREE.BufferGeometry {
  const radii = [0];
  let step = innerStep;
  while (radii[radii.length - 1] < radius) {
    radii.push(radii[radii.length - 1] + step);
    step *= growth;
  }
  const pos: number[] = [0, 0, 0];
  for (let r = 1; r < radii.length; r++) {
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      pos.push(Math.cos(a) * radii[r], 0, Math.sin(a) * radii[r]);
    }
  }
  const idx: number[] = [];
  const ring = (r: number, s: number) => 1 + (r - 1) * segments + (s % segments);
  for (let s = 0; s < segments; s++) idx.push(0, ring(1, s + 1), ring(1, s));
  for (let r = 1; r < radii.length - 1; r++) {
    for (let s = 0; s < segments; s++) {
      const a = ring(r, s);
      const b = ring(r, s + 1);
      const c = ring(r + 1, s);
      const d = ring(r + 1, s + 1);
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  return geo;
}

const WAVE_COUNT = WAVES.length;

const heightLookup = /* glsl */ `
  uniform sampler2D uHeightTex;
  uniform float uHalf;
  uniform float uCell;
  uniform float uVerts;
  float groundAt(vec2 xz) {
    vec2 uv = ((xz + uHalf) / uCell + 0.5) / uVerts;
    if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) return -14.0;
    return texture2D(uHeightTex, uv).r;
  }
`;

const vertexShader = /* glsl */ `
  #define WAVE_COUNT ${WAVE_COUNT}
  uniform float uTime;
  uniform float uWaterLevel;
  uniform float uWaveScale;
  uniform vec2 uGridOrigin;
  uniform vec4 uWaves[WAVE_COUNT]; // dir.xz, steepness, wavelength
  varying vec3 vWorld;
  varying vec3 vWaveNormal;
  varying float vCrest;
  ${heightLookup}
  #include <fog_pars_vertex>

  void main() {
    vec2 p = position.xz + uGridOrigin;
    float depth = max(uWaterLevel - groundAt(p), 0.0);
    // Calm lagoon, swells beyond the reef (same as waveAmplitudeScale in waves.ts).
    float amp = uWaveScale * (0.12 + 0.88 * smoothstep(1.5, 9.0, depth));
    float hor = smoothstep(0.2, 2.5, depth);
    vec3 disp = vec3(0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 binormal = vec3(0.0, 0.0, 1.0);
    for (int i = 0; i < WAVE_COUNT; i++) {
      vec4 w = uWaves[i];
      float k = 6.28318530718 / w.w;
      float c = sqrt(${WAVE_GRAVITY.toFixed(2)} / k);
      float st = w.z * amp;
      float a = st / k;
      float f = k * (dot(w.xy, p) - c * uTime);
      float cf = cos(f);
      float sf = sin(f);
      disp += vec3(w.x * a * cf * hor, a * sf, w.y * a * cf * hor);
      tangent += vec3(-w.x * w.x * st * sf * hor, w.x * st * cf, -w.x * w.y * st * sf * hor);
      binormal += vec3(-w.x * w.y * st * sf * hor, w.y * st * cf, -w.y * w.y * st * sf * hor);
    }
    vWaveNormal = normalize(cross(binormal, tangent));
    vCrest = disp.y / ${MAX_WAVE_HEIGHT.toFixed(4)};
    vec3 world = vec3(p.x + disp.x, uWaterLevel + disp.y, p.y + disp.z);
    vWorld = world;
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uWaterLevel;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyColor;
  uniform vec3 uLightTint;
  uniform vec3 uShallow;
  uniform vec3 uMid;
  uniform vec3 uDeep;
  uniform float uFoamAmount;
  varying vec3 vWorld;
  varying vec3 vWaveNormal;
  varying float vCrest;
  ${heightLookup}
  #include <fog_pars_fragment>

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float ripples(vec2 p, float t) {
    return vnoise(p * 0.9 - vec2(t * 0.09, -t * 0.07)) * 0.55
         + vnoise(p * 2.4 + vec2(-t * 0.14, t * 0.11)) * 0.3
         + vnoise(p * 6.0 + vec2(t * 0.3, t * 0.2)) * 0.15;
  }

  void main() {
    float depth = max(vWorld.y - groundAt(vWorld.xz), 0.0);

    // Big shapes come from the waves; fine ripples from noise on top.
    float e = 0.15;
    float h0 = ripples(vWorld.xz, uTime);
    float hx = ripples(vWorld.xz + vec2(e, 0.0), uTime);
    float hz = ripples(vWorld.xz + vec2(0.0, e), uTime);
    float camDist = length(cameraPosition - vWorld);
    float detail = 0.22 * mix(0.4, 1.0, smoothstep(0.0, 2.0, depth)) * (1.0 - smoothstep(30.0, 220.0, camDist) * 0.9);
    vec3 n = normalize(vWaveNormal + vec3((h0 - hx) / e * detail, 0.0, (h0 - hz) / e * detail));

    vec3 viewDir = normalize(cameraPosition - vWorld);
    float fres = 0.03 + 0.97 * pow(1.0 - max(dot(n, viewDir), 0.0), 5.0);

    vec3 water = mix(uShallow, uMid, smoothstep(0.0, 1.6, depth));
    water = mix(water, uDeep, smoothstep(1.6, 9.0, depth));
    // Light passing through the thin top of a crest looks greener.
    water = mix(water, uShallow * 1.15, clamp(vCrest, 0.0, 1.0) * 0.25 * smoothstep(3.0, 9.0, depth));
    // Slightly deeper colour at grazing angles gives the water a richer,
    // more readable glassy surface without relying on screen-space effects.
    vec3 col = mix(water * uLightTint, uSkyColor, fres * 0.72);
    col = mix(col, uDeep * uLightTint, fres * 0.12);

    // Layer a broad sun glint over the sharp specular sparkle. The broad
    // lobe makes the sea feel reflective; the tight lobe catches wave peaks.
    vec3 r = reflect(-uSunDir, n);
    float rv = max(dot(r, viewDir), 0.0);
    float sunGlint = pow(rv, 72.0) * 0.22 + pow(rv, 220.0) * 2.8;
    col += uSunColor * sunGlint * (0.65 + 0.35 * smoothstep(0.0, 5.0, depth));

    // Foam: where waves wash onto the sand (moves with them), rolling lines
    // in the shallows, and whitecaps on the tallest crests out at sea.
    float fn = vnoise(vWorld.xz * 2.2 + uTime * 0.25)
             * 0.65 + vnoise(vWorld.xz * 5.4 - uTime * 0.18) * 0.35;
    float shore = 1.0 - smoothstep(0.0, 0.28, depth);
    float lines = smoothstep(0.8, 1.0, sin(depth * 16.0 - uTime * 2.0 + vnoise(vWorld.xz * 0.6) * 5.0)) * (1.0 - smoothstep(0.08, 0.55, depth));
    float caps = smoothstep(0.62, 0.95, vCrest) * smoothstep(0.35, 0.8, vnoise(vWorld.xz * 0.7 + uTime * 0.1)) * smoothstep(4.0, 10.0, depth);
    float foam = clamp(shore * (0.45 + fn * 0.7) + lines * fn * 0.7 + caps * (0.5 + fn * 0.5), 0.0, 1.0) * uFoamAmount;
    col = mix(col, vec3(0.93, 0.96, 0.95) * uLightTint, foam);

    float alpha = mix(0.3, 0.95, smoothstep(0.0, 2.6, depth));
    alpha = max(alpha, foam * 0.9);
    alpha = max(alpha, fres * 0.8);

    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/**
 * Water surface. Depth comes from the terrain height texture and drives
 * colour, transparency, foam and how big the waves get. `uWaterLevel` is the
 * calm sea level (it moves with the tide); waves ride on top of it.
 * With `waves: false` it's a still pool (the spring).
 */
export function buildWater(
  hf: HeightField,
  heightTex: THREE.DataTexture,
  opts: { colors: WaterColors; foam?: number; waves?: boolean; geometry?: THREE.BufferGeometry },
): { mesh: THREE.Mesh; uniforms: WaterUniforms } {
  const uniforms: WaterUniforms = {
    uWaterLevel: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uSkyColor: { value: new THREE.Color('#9fd3ea') },
    uLightTint: { value: new THREE.Color(1, 1, 1) },
    uGridOrigin: { value: new THREE.Vector2() },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]) as Record<string, THREE.IUniform>,
  });
  Object.assign(material.uniforms, {
    ...uniforms,
    uTime: sharedUniforms.uTime,
    uWaveScale: { value: opts.waves === false ? 0 : 1 },
    uWaves: { value: WAVES.map((w) => new THREE.Vector4(w.dirX, w.dirZ, w.steepness, w.wavelength)) },
    uHeightTex: { value: heightTex },
    uHalf: { value: hf.half },
    uCell: { value: hf.cell },
    uVerts: { value: hf.verts },
    uShallow: { value: new THREE.Color(opts.colors.shallow) },
    uMid: { value: new THREE.Color(opts.colors.mid) },
    uDeep: { value: new THREE.Color(opts.colors.deep) },
    uFoamAmount: { value: opts.foam ?? 1 },
  });

  const mesh = new THREE.Mesh(opts.geometry ?? createOceanGrid(), material);
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}
