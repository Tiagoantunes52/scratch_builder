import * as THREE from 'three';
import { drawAsOverlay } from '../core/layers';
import { sceneTextures } from '../core/sceneTextures';
import type { HeightField } from './HeightField';
import { sharedUniforms } from './materials';
import { SKY_GLSL, skyUniforms } from './skyShader';
import { MAX_WAVE_HEIGHT, WAVE_GRAVITY, WAVES } from './waves';

export interface WaterColors {
  shallow: THREE.ColorRepresentation;
  mid: THREE.ColorRepresentation;
  deep: THREE.ColorRepresentation;
}

export interface WaterUniforms {
  uWaterLevel: { value: number };
  /** Height of the waves; 0 for a still pool. */
  uWaveScale: { value: number };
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
  uniform vec3 uLightTint;
  uniform vec3 uShallow;
  uniform vec3 uMid;
  uniform vec3 uDeep;
  uniform float uFoamAmount;
  uniform float uTurbidity;
  uniform float uSunClear;
  uniform sampler2D uSceneColor;
  uniform sampler2D uSceneDepth;
  uniform vec2 uResolution;
  uniform vec2 uNearFar;
  uniform sampler2D uReflection;
  uniform mat4 uReflMatrix;
  uniform float uReflect;
  uniform float uMirror;
  varying vec3 vWorld;
  varying vec3 vWaveNormal;
  varying float vCrest;
  ${heightLookup}
  ${SKY_GLSL}
  #include <fog_pars_fragment>

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  // Distance from the camera plane, from a depth buffer value.
  float viewDistance(float d) {
    float z = d * 2.0 - 1.0;
    return 2.0 * uNearFar.x * uNearFar.y / (uNearFar.y + uNearFar.x - z * (uNearFar.y - uNearFar.x));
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
    float facing = max(dot(n, viewDir), 0.0);
    // Distant waves hide each other's grazing sides, so the far sea mirrors less.
    float fres = 0.02 + 0.98 * pow(1.0 - facing, 5.0) * mix(1.0, 0.55, smoothstep(40.0, 400.0, camDist));

    // What lies behind the surface (RenderPipeline drew it first), bent by the waves.
    // How far the light travels through water is what colours it.
    vec2 screen = gl_FragCoord.xy / uResolution;
    float surfaceZ = viewDistance(gl_FragCoord.z);
    float perZ = camDist / max(surfaceZ, 1e-3); // along the view ray, per unit of camera depth
    float thick = max(viewDistance(texture2D(uSceneDepth, screen).r) - surfaceZ, 0.0) * perZ;
    vec2 bent = screen + n.xz * 0.045 * clamp(thick * 0.3, 0.0, 1.0) / max(surfaceZ * 0.04, 1.0);
    // Bent onto something in front of the water (a leg, a rock): don't.
    float bentThick = (viewDistance(texture2D(uSceneDepth, bent).r) - surfaceZ) * perZ;
    float keep = smoothstep(-0.05, 0.25, bentThick);
    bent = mix(screen, bent, keep);
    thick = mix(thick, max(bentThick, 0.0), keep);
    vec3 behind = texture2D(uSceneColor, bent).rgb;
    // Red goes first, then green: shallows turn turquoise, depths blue.
    vec3 through = exp(-vec3(2.3, 0.45, 0.36) * uTurbidity * thick);

    // Reflection: the sky, the island mirrored over it, and the sun's glitter.
    vec3 r = reflect(-viewDir, n);
    r = normalize(vec3(r.x, abs(r.y) + 0.02, r.z));
    vec3 reflected = skyGradient(r);
    if (fres > 0.06) reflected = addClouds(reflected, r, 2);
    if (uReflect * uMirror > 0.0) {
      vec4 m = uReflMatrix * vec4(vWorld.x, uWaterLevel, vWorld.z, 1.0);
      vec2 at = m.xy / m.w + n.xz * 0.06 / max(1.0, camDist * 0.02);
      // Rougher, blurrier further off, where each pixel covers many waves.
      vec4 island = texture2D(uReflection, at, clamp(log2(camDist * 0.08 + 1.0), 0.0, 4.0));
      reflected = reflected * (1.0 - island.a) + island.rgb;
    }
    float glint = max(dot(r, uSunDir), 0.0);
    vec3 sparkle = uSunColor * (pow(glint, 600.0) * 14.0 + pow(glint, 60.0) * 0.35) * (1.0 - uNight) * uSunClear;
    float moonGlint = max(dot(r, uMoonDir), 0.0);
    sparkle += vec3(0.5, 0.6, 0.85) * (pow(moonGlint, 350.0) * 2.2 + pow(moonGlint, 36.0) * 0.07) * uNight * uSunClear;

    // Light scattered back by the water itself, more of it the further you look through.
    vec3 body = mix(uShallow, uMid, smoothstep(0.0, 1.8, depth));
    body = mix(body, uDeep, smoothstep(1.8, 9.0, depth));
    // Light passing through the thin top of a crest looks greener.
    body = mix(body, uShallow, clamp(vCrest, 0.0, 1.0) * 0.25 * smoothstep(3.0, 9.0, depth));
    vec3 water = behind * through + body * uLightTint * (1.0 - through);

    // Foam: where waves wash onto the sand (moves with them), rolling lines
    // in the shallows, and whitecaps on the tallest crests out at sea.
    float fn = vnoise(vWorld.xz * 2.2 + uTime * 0.25);
    float bubbles = vnoise(vWorld.xz * 9.0 - uTime * 0.4) * 0.6 + vnoise(vWorld.xz * 21.0 + uTime * 0.3) * 0.4;
    // Broken into patches that drift with the waves, never a solid rim along the beach.
    float shore = (1.0 - smoothstep(0.0, 0.22, depth)) * smoothstep(0.3, 0.75, vnoise(vWorld.xz * 0.55 + uTime * 0.12) * 0.6 + fn * 0.4);
    float lines = smoothstep(0.8, 1.0, sin(depth * 16.0 - uTime * 2.0 + vnoise(vWorld.xz * 0.6) * 5.0)) * (1.0 - smoothstep(0.08, 0.55, depth));
    float caps = smoothstep(0.62, 0.95, vCrest) * smoothstep(0.35, 0.8, vnoise(vWorld.xz * 0.7 + uTime * 0.1)) * smoothstep(4.0, 10.0, depth);
    // Where the water is thin over anything (rocks, a swimmer, the beach), in drifting patches.
    float contact = (1.0 - smoothstep(0.02, 0.3, thick)) * smoothstep(0.35, 0.65, vnoise(vWorld.xz * 0.9 + uTime * 0.15)) * 0.6;
    float foam = clamp(shore * (0.35 + fn * 0.65) + lines * fn * 0.7 + caps * (0.5 + fn * 0.5) + contact, 0.0, 1.0);
    foam = smoothstep(0.25, 0.85, foam * (0.55 + bubbles * 0.9)) * uFoamAmount;

    // A film a few centimetres thin hardly reflects: the waterline melts into the wet sand.
    float film = smoothstep(0.0, 0.12 + camDist * 5e-4, thick);
    vec3 col = mix(water, reflected, fres * film) + sparkle * film;
    col = mix(col, vec3(0.86, 0.9, 0.9) * uLightTint * (1.0 - 0.55 * uNight), foam * 0.8);
    // Fog on the surface only; what's behind it was fogged when it was drawn.
    #ifdef USE_FOG
      col = mix(col, fogColor, smoothstep(fogNear, fogFar, vFogDepth) * film);
    #endif
    // Linear HDR: RenderPipeline does the tone mapping.
    gl_FragColor = vec4(col, 1.0);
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
  opts: { colors: WaterColors; foam?: number; turbidity?: number; waves?: boolean; mirror?: boolean; geometry?: THREE.BufferGeometry },
): { mesh: THREE.Mesh; uniforms: WaterUniforms } {
  const uniforms: WaterUniforms = {
    uWaterLevel: { value: 0 },
    uWaveScale: { value: opts.waves === false ? 0 : 1 },
    uLightTint: { value: new THREE.Color(1, 1, 1) },
    uGridOrigin: { value: new THREE.Vector2() },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    // It blends with what's behind it itself (see the refraction above).
    transparent: true,
    blending: THREE.NoBlending,
    depthWrite: false,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]) as Record<string, THREE.IUniform>,
  });
  Object.assign(material.uniforms, {
    ...skyUniforms,
    ...sceneTextures,
    ...uniforms,
    /** Only the sea mirrors the island: the pool lies higher than its mirror. */
    uMirror: { value: opts.mirror ? 1 : 0 },
    uTime: sharedUniforms.uTime,
    uWaves: { value: WAVES.map((w) => new THREE.Vector4(w.dirX, w.dirZ, w.steepness, w.wavelength)) },
    uHeightTex: { value: heightTex },
    uHalf: { value: hf.half },
    uCell: { value: hf.cell },
    uVerts: { value: hf.verts },
    uShallow: { value: new THREE.Color(opts.colors.shallow) },
    uMid: { value: new THREE.Color(opts.colors.mid) },
    uDeep: { value: new THREE.Color(opts.colors.deep) },
    uFoamAmount: { value: opts.foam ?? 1 },
    /** How fast the water turns opaque, per metre looked through. */
    uTurbidity: { value: opts.turbidity ?? 0.22 },
  });

  const mesh = new THREE.Mesh(opts.geometry ?? createOceanGrid(), material);
  mesh.renderOrder = 1;
  drawAsOverlay(mesh);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}
