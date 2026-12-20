import * as THREE from 'three';
import { lerp, smoothstep } from '../core/math';

/**
 * Large, soft lighting that shadow maps can't give: clouds drifting in front
 * of the sun, and the dimmer ambient light under trees and buildings. Both are
 * small textures laid over the island, read once per vertex.
 */

/** Must match SKY_GLSL in skyShader.ts, so shade on the ground fits the clouds overhead. */
const CLOUD_SCALE = 1.15;
const CLOUD_DRIFT = [0.0045, 0.0018] as const;
const FAIR_EDGE = [0.52, 0.74] as const;
const OVERCAST_EDGE = [0.16, 0.42] as const;
/** How high the clouds are, in metres. Sets how large their shadows are. */
const CLOUD_HEIGHT = 420;

const CLOUD_TEXELS = 64;
const CLOUD_AREA = 480;
/** Rows recomputed per frame; clouds move slowly, so a full refresh can take a few. */
const CLOUD_ROWS = 8;
/** Share of the sunlight a thick cloud takes away, in fair weather and when overcast. */
const CLOUD_SHADE = [0.68, 0.94] as const;

const SHADE_TEXELS = 512;
const SHADE_AREA = 320;

function byteTexture(size: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(size * size).fill(255), size, size, THREE.RedFormat);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

const uniforms = {
  uCloudMap: { value: byteTexture(CLOUD_TEXELS) },
  uShadeMap: { value: byteTexture(SHADE_TEXELS) },
};

/** Whether solid things write their sunlit share into alpha (RenderPipeline turns it off for the reflection, where alpha means coverage). */
export const directShare = { value: true };

/** 0..1: how soaked everything is. Set by the weather. */
export const wetness = { value: 0 };

const fract = (v: number) => v - Math.floor(v);

function hash(x: number, y: number): number {
  let a = fract(x * 0.1031);
  let b = fract(y * 0.1031);
  let c = fract(x * 0.1031);
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}

function noise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const top = hash(ix, iy) * (1 - u) + hash(ix + 1, iy) * u;
  const bottom = hash(ix, iy + 1) * (1 - u) + hash(ix + 1, iy + 1) * u;
  return top * (1 - v) + bottom * v;
}

/** How thick the clouds are (0..1) between a point on the ground and the sun or moon. */
export function cloudCoverAt(x: number, z: number, time: number, light: { x: number; y: number; z: number }, cloudiness = 0): number {
  if (light.y <= 0.03) return 0;
  let px = (light.x / (light.y + 0.12) + x / CLOUD_HEIGHT) * CLOUD_SCALE + time * CLOUD_DRIFT[0];
  let py = (light.z / (light.y + 0.12) + z / CLOUD_HEIGHT) * CLOUD_SCALE + time * CLOUD_DRIFT[1];
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let i = 0; i < 5; i++) {
    sum += noise(px, py) * amp;
    total += amp;
    const nx = 1.6 * px - 1.2 * py + 17.3;
    py = 1.2 * px + 1.6 * py + 17.3;
    px = nx;
    amp *= 0.5;
  }
  return smoothstep(lerp(FAIR_EDGE[0], OVERCAST_EDGE[0], cloudiness), lerp(FAIR_EDGE[1], OVERCAST_EDGE[1], cloudiness), sum / total) * smoothstep(0.03, 0.22, light.y);
}

/** Keeps the cloud shadows moving. */
export class CloudShadows {
  private row = 0;
  private ready = false;

  update(time: number, light: THREE.Vector3, cloudiness: number): void {
    const shade = lerp(CLOUD_SHADE[0], CLOUD_SHADE[1], cloudiness);
    const tex = uniforms.uCloudMap.value;
    const data = tex.image.data as Uint8Array;
    const rows = this.ready ? CLOUD_ROWS : CLOUD_TEXELS;
    this.ready = true;
    for (let i = 0; i < rows; i++) {
      const z = ((this.row + 0.5) / CLOUD_TEXELS - 0.5) * CLOUD_AREA;
      for (let c = 0; c < CLOUD_TEXELS; c++) {
        const x = ((c + 0.5) / CLOUD_TEXELS - 0.5) * CLOUD_AREA;
        data[this.row * CLOUD_TEXELS + c] = 255 * (1 - shade * cloudCoverAt(x, z, time, light, cloudiness));
      }
      this.row = (this.row + 1) % CLOUD_TEXELS;
    }
    tex.needsUpdate = true;
  }
}

/** Ambient light blocked by things standing on the ground. */
export class ShadeMap {
  /** Summed density per texel, so overlapping shade adds up and can be taken away again. */
  private readonly density = new Float32Array(SHADE_TEXELS * SHADE_TEXELS);
  private dirty = true;

  /** Darken a soft circle; `strength` is the share of light lost at its centre. Returns a function that undoes it. */
  add(x: number, z: number, radius: number, strength: number): () => void {
    const depth = -Math.log(1 - Math.min(0.95, strength));
    this.splat(x, z, radius, depth);
    let there = true;
    return () => {
      if (there) this.splat(x, z, radius, -depth);
      there = false;
    };
  }

  /** 0..1: the share of ambient light that reaches a point. */
  at(x: number, z: number): number {
    const c = Math.floor((x / SHADE_AREA + 0.5) * SHADE_TEXELS);
    const r = Math.floor((z / SHADE_AREA + 0.5) * SHADE_TEXELS);
    if (c < 0 || r < 0 || c >= SHADE_TEXELS || r >= SHADE_TEXELS) return 1;
    return Math.exp(-Math.max(0, this.density[r * SHADE_TEXELS + c]));
  }

  /** Uploads changes, if there are any. */
  update(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const tex = uniforms.uShadeMap.value;
    const data = tex.image.data as Uint8Array;
    for (let i = 0; i < data.length; i++) data[i] = 255 * Math.exp(-Math.max(0, this.density[i]));
    tex.needsUpdate = true;
  }

  private splat(x: number, z: number, radius: number, depth: number) {
    const texel = SHADE_AREA / SHADE_TEXELS;
    const cx = (x / SHADE_AREA + 0.5) * SHADE_TEXELS - 0.5;
    const cz = (z / SHADE_AREA + 0.5) * SHADE_TEXELS - 0.5;
    const r = radius / texel;
    for (let j = Math.max(0, Math.ceil(cz - r)); j <= Math.min(SHADE_TEXELS - 1, cz + r); j++) {
      for (let i = Math.max(0, Math.ceil(cx - r)); i <= Math.min(SHADE_TEXELS - 1, cx + r); i++) {
        const d = Math.hypot(i - cx, j - cz) / r;
        if (d < 1) this.density[j * SHADE_TEXELS + i] += depth * (1 - d * d) ** 2;
      }
    }
    this.dirty = true;
  }
}

/** Replace text that must be there: a three.js update that moves it should fail loudly. */
function swap(source: string, find: string, replacement: string): string {
  if (!source.includes(find)) throw new Error(`groundLight: "${find}" is missing from the shader`);
  return source.replace(find, replacement);
}

/**
 * Adds both effects to a built-in lit material; call it from onBeforeCompile.
 * `onGround` is for the terrain and grass. Other things only darken near their
 * foot: a tree's own crown isn't in its shade.
 */
export function applyGroundLight(shader: { uniforms: Record<string, THREE.IUniform>; vertexShader: string; fragmentShader: string }, onGround = false): void {
  Object.assign(shader.uniforms, uniforms, { uWet: wetness, uDirectShare: directShare });
  const rise = onGround
    ? 'float groundRise = 0.0;'
    : `vec4 groundRoot = vec4(0.0, 0.0, 0.0, 1.0);
       #ifdef USE_INSTANCING
         groundRoot = instanceMatrix * groundRoot;
       #endif
       float groundRise = worldPosition.y - (modelMatrix * groundRoot).y;`;
  shader.vertexShader = swap(shader.vertexShader, '#include <common>', '#include <common>\nuniform sampler2D uCloudMap;\nuniform sampler2D uShadeMap;\nvarying vec2 vGroundLight;');
  shader.vertexShader = swap(
    shader.vertexShader,
    '#include <worldpos_vertex>',
    `#include <worldpos_vertex>
    vGroundLight = vec2(1.0);
    #ifdef USE_SHADOWMAP
    {
      ${rise}
      vGroundLight.x = texture2D(uCloudMap, worldPosition.xz / ${CLOUD_AREA.toFixed(1)} + 0.5).r;
      float shade = texture2D(uShadeMap, worldPosition.xz / ${SHADE_AREA.toFixed(1)} + 0.5).r;
      vGroundLight.y = mix(shade, 1.0, smoothstep(0.3, 3.0, groundRise));
    }
    #endif`,
  );
  const sun = 'getSunLightInfo( sunLight, directLight );';
  shader.fragmentShader = swap(shader.fragmentShader, '#include <common>', '#include <common>\nvarying vec2 vGroundLight;\nuniform float uWet;\nuniform bool uDirectShare;');
  // Wet things are darker and shinier, but not under a roof or a dense tree.
  const material = shader.fragmentShader.includes('#include <lights_physical_fragment>') ? '#include <lights_physical_fragment>' : '#include <lights_lambert_fragment>';
  shader.fragmentShader = swap(
    shader.fragmentShader,
    material,
    `{
      float wetness = uWet * smoothstep(0.4, 0.75, vGroundLight.y);
      diffuseColor.rgb *= 1.0 - 0.34 * wetness;
      #ifdef STANDARD
        roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.38), wetness * 0.8);
      #endif
    }
    ${material}`,
  );
  shader.fragmentShader = swap(
    shader.fragmentShader,
    '#include <lights_fragment_begin>',
    swap(THREE.ShaderChunk.lights_fragment_begin, sun, `${sun}\n\t\tdirectLight.color *= vGroundLight.x;`),
  );
  shader.fragmentShader = swap(
    shader.fragmentShader,
    '#include <aomap_fragment>',
    '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= vGroundLight.y;\n#ifdef STANDARD\n  reflectedLight.indirectSpecular *= vGroundLight.y;\n#endif',
  );
  shader.fragmentShader = swap(shader.fragmentShader, '#include <opaque_fragment>', DIRECT_SHARE);
}

/**
 * Solid pixels don't need their alpha, so it tells RenderPipeline how much of
 * the light comes straight from the sun or a fire: ambient occlusion must not
 * darken that part. Leaves keep their alpha (it softens their edges), and so
 * count as fully lit.
 */
const DIRECT_SHARE = /* glsl */ `
  #include <opaque_fragment>
  #ifdef OPAQUE
  {
    const vec3 lum = vec3(0.2126, 0.7152, 0.0722);
    float direct = dot(reflectedLight.directDiffuse + reflectedLight.directSpecular + totalEmissiveRadiance, lum);
    float ambient = dot(reflectedLight.indirectDiffuse + reflectedLight.indirectSpecular, lum);
    gl_FragColor.a = uDirectShare ? direct / max(direct + ambient, 1e-5) : 1.0;
  }
  #endif
`;

/** For materials without any other shader changes, such as the character's. */
export function receiveGroundLight<T extends THREE.Material>(material: T): T {
  material.onBeforeCompile = (shader) => applyGroundLight(shader);
  material.customProgramCacheKey = () => 'ground-light';
  return material;
}
