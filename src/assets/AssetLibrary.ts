import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { applyPropShader } from '../world/materials';
import type { Model } from '../world/models/registry';

/** Shape of public/assets/assets.json, written by scripts/build-assets.mjs. */
/** Who made an asset and under which licence (from scripts/build-assets.mjs). */
export interface AssetCredit {
  title: string;
  author?: string;
  source: string;
  url?: string;
  licence: string;
  usedFor: string;
  /** How the asset was modified (CC BY asks for this). */
  changes?: string;
}

export interface AssetManifest {
  models: Record<string, { url: string; variants: string[]; lods: number }>;
  textures: Record<string, { url: string; ktx2Url?: string; average: [number, number, number] }>;
  /** HDR image used for image-based lighting, with where its sun is. */
  environment?: { url: string; sunAzimuth: number; sunElevation: number } | null;
  /** One entry per asset in use. */
  credits?: AssetCredit[];
  /** The animated player character (see scripts/build-character.mjs). */
  character?: CharacterManifest;
}

/** Shape of public/assets/media/media.json, written by scripts/build-media.mjs. */
export interface MediaManifest {
  /** Several urls are variations of one sound; `loop` is the part to repeat, in seconds. */
  sounds: Record<string, { urls: string[]; loop?: { start: number; end: number } }>;
  /** Equirectangular map of the night sky, stored as square roots. */
  stars: string | null;
  credits: AssetCredit[];
}

export interface CharacterManifest {
  /** Skinned bodies by body type; pelvisHeight is the pelvis bone's rest height. */
  bodies: Record<string, { url: string; pelvisHeight: number }>;
  /** Hair styles (node names) in Head-bone space, with the body each was made for. */
  hair: { url: string; styles: Record<string, string> };
  /** Clips on a bare skeleton, and how fast the moving ones travel (m/s). */
  anims: { url: string; pelvisHeight: number; speeds: Record<string, number> };
}

/** Loaded character parts (only when the bodies and clips all loaded). */
export interface CharacterAssets {
  meta: CharacterManifest;
  bodies: Record<string, THREE.Object3D>;
  hair: THREE.Object3D | null;
  clips: THREE.AnimationClip[];
}

export interface EnvironmentAsset {
  /** Equirectangular HDR texture (turned into a lighting map per renderer). */
  texture: THREE.Texture;
  /** Direction of the photographed sun: atan2(z, x) in radians. */
  sunAzimuth: number;
}

export interface ModelBuildOptions {
  /** Node name prefix inside the .glb (defaults to the asset name). */
  variant?: string;
  /** Uniform scale baked into the geometry. */
  scale?: number;
  /** Vertical offset baked in (negative sinks it into the ground). */
  yOffset?: number;
  /** Max camera distance for each LOD; the last one should be Infinity. */
  lodDistances?: number[];
}

export type ProgressFn = (done: number, total: number, label: string) => void;

const COLOR_TEXTURES = /_color$/;
/** Asset materials that are foliage, so sunlight shines through them. */
const LEAF_MATERIALS = /crown|leaves|fronds|fern|anthurium|calathea|weed|grass/i;
/** Those with small leaves, lit by their place in the crown (see `crown` in scripts/build-assets.mjs). */
const CROWN_MATERIALS = /leaves/i;

/**
 * Copy a geometry with plain float attributes. Compressed (quantized) glTF
 * stores positions as normalised integers; transforming those in place would
 * clamp everything into a unit cube.
 */
function toFloat32(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) {
    const a = attr as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) {
      for (let c = 0; c < a.itemSize; c++) out[i * a.itemSize + c] = a.getComponent(i, c);
    }
    // Written by scripts/crown-shade.mjs.
    geo.setAttribute(name === '_shade' ? 'aShade' : name, new THREE.BufferAttribute(out, a.itemSize));
  }
  if (src.index) geo.setIndex(src.index.clone());
  return geo;
}

/**
 * Loads the optimised assets listed in assets.json. Anything missing or
 * broken is skipped with a warning, and the game keeps its placeholder.
 */
export class AssetLibrary {
  manifest: AssetManifest = { models: {}, textures: {} };
  /** Sounds and the star map. Loaded by whoever uses them, after the game has started. */
  media: MediaManifest | null = null;
  private gltfs = new Map<string, GLTF>();
  private textures = new Map<string, THREE.Texture>();
  private materialCache = new Map<string, THREE.Material>();
  environment: EnvironmentAsset | null = null;
  /** The animated player character, or null (the game then shows a placeholder). */
  character: CharacterAssets | null = null;

  constructor(private readonly baseUrl = `${import.meta.env.BASE_URL}assets/`) {}

  async load(onProgress?: ProgressFn, renderer?: THREE.WebGLRenderer): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}assets.json`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.manifest = (await res.json()) as AssetManifest;
    } catch (err) {
      console.info('[assets] no asset manifest found, using placeholder art', err);
      return;
    }

    try {
      const res = await fetch(this.url('media/media.json'), { cache: 'no-cache' });
      if (res.ok) this.media = (await res.json()) as MediaManifest;
    } catch (err) {
      console.info('[assets] no sounds or star map found', err);
    }

    const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const ktx2Loader = renderer
      ? new KTX2Loader().setTranscoderPath(`${import.meta.env.BASE_URL}basis/`).setWorkerLimit(2).detectSupport(renderer)
      : null;
    if (ktx2Loader) gltfLoader.setKTX2Loader(ktx2Loader);
    const texLoader = new THREE.TextureLoader();
    const jobs: Array<{ label: string; run: () => Promise<void> }> = [
      ...Object.entries(this.manifest.models).map(([key, m]) => ({
        label: key,
        run: async () => {
          this.gltfs.set(key, await gltfLoader.loadAsync(this.baseUrl + m.url));
        },
      })),
      ...Object.entries(this.manifest.textures).map(([key, t]) => ({
        label: key,
        run: async () => {
          let tex: THREE.Texture;
          if (t.ktx2Url && ktx2Loader) {
            try {
              tex = await ktx2Loader.loadAsync(this.baseUrl + t.ktx2Url);
            } catch (err) {
              console.warn(`[assets] KTX2 texture "${key}" failed; using WebP fallback`, err);
              tex = await texLoader.loadAsync(this.baseUrl + t.url);
            }
          } else {
            tex = await texLoader.loadAsync(this.baseUrl + t.url);
          }
          tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
          tex.colorSpace = COLOR_TEXTURES.test(key) ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          this.textures.set(key, tex);
        },
      })),
    ];

    const ch = this.manifest.character;
    const parts: { bodies: Record<string, THREE.Object3D>; hair: THREE.Object3D | null; clips: THREE.AnimationClip[] | null } = { bodies: {}, hair: null, clips: null };
    if (ch) {
      for (const [body, b] of Object.entries(ch.bodies)) {
        jobs.push({ label: `character ${body}`, run: async () => void (parts.bodies[body] = (await gltfLoader.loadAsync(this.baseUrl + b.url)).scene) });
      }
      jobs.push({ label: 'character hair', run: async () => void (parts.hair = (await gltfLoader.loadAsync(this.baseUrl + ch.hair.url)).scene) });
      jobs.push({ label: 'character animations', run: async () => void (parts.clips = (await gltfLoader.loadAsync(this.baseUrl + ch.anims.url)).animations) });
    }

    const env = this.manifest.environment;
    if (env) {
      jobs.push({
        label: 'environment',
        run: async () => {
          const texture = await new HDRLoader().loadAsync(this.baseUrl + env.url);
          texture.mapping = THREE.EquirectangularReflectionMapping;
          this.environment = { texture, sunAzimuth: env.sunAzimuth };
        },
      });
    }

    let done = 0;
    onProgress?.(0, jobs.length, '');
    await Promise.all(
      jobs.map(async (job) => {
        try {
          await job.run();
        } catch (err) {
          console.warn(`[assets] could not load "${job.label}", keeping the placeholder`, err);
        } finally {
          onProgress?.(++done, jobs.length, job.label);
        }
      }),
    );
    ktx2Loader?.dispose();
    if (ch && parts.clips && Object.keys(parts.bodies).length) {
      this.character = { meta: ch, bodies: parts.bodies, hair: parts.hair, clips: parts.clips };
    }
  }

  /** Full address of a file listed in a manifest. */
  url(path: string): string {
    return this.baseUrl + path;
  }

  /** Credits for the art in use (empty when running on placeholder art). */
  credits(): AssetCredit[] {
    return [...(this.manifest.credits ?? []), ...(this.media?.credits ?? [])];
  }

  texture(key: string): THREE.Texture | undefined {
    return this.textures.get(key);
  }

  /** Average linear colour of a texture (for using it as detail on a palette colour). */
  averageColor(key: string): THREE.Color | undefined {
    const avg = this.manifest.textures[key]?.average;
    return avg ? new THREE.Color(avg[0], avg[1], avg[2]) : undefined;
  }

  hasModel(asset: string, variant?: string): boolean {
    const gltf = this.gltfs.get(asset);
    if (!gltf) return false;
    return !variant || !!gltf.scene.getObjectByName(`${variant}_lod0`);
  }

  /** A material of a loaded model by name, e.g. to reuse its bark photo elsewhere. */
  material(asset: string, name: string): THREE.MeshStandardMaterial | undefined {
    let found: THREE.MeshStandardMaterial | undefined;
    this.gltfs.get(asset)?.scene.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial && o.material.name === name) found = o.material;
    });
    return found;
  }

  /** Turn a loaded .glb into a game Model: one entry per LOD, transforms baked in. */
  buildModel(asset: string, opts: ModelBuildOptions, sway: number): Model | null {
    const gltf = this.gltfs.get(asset);
    if (!gltf) return null;
    const prefix = opts.variant ?? asset;
    const lods: Model['lods'] = [];
    gltf.scene.updateMatrixWorld(true);
    for (let i = 0; ; i++) {
      const node = gltf.scene.getObjectByName(`${prefix}_lod${i}`);
      if (!node) break;
      const bake = new THREE.Matrix4()
        .makeTranslation(0, opts.yOffset ?? 0, 0)
        .multiply(new THREE.Matrix4().makeScale(opts.scale ?? 1, opts.scale ?? 1, opts.scale ?? 1));
      const parts: Model['lods'][number]['parts'] = [];
      node.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        // The pipeline puts every LOD at the origin; the world matrix only holds
        // the decompression transform of quantized vertices, which must be kept.
        const geometry = toFloat32(o.geometry as THREE.BufferGeometry).applyMatrix4(new THREE.Matrix4().multiplyMatrices(bake, o.matrixWorld));
        geometry.computeBoundingSphere();
        parts.push({ geometry, material: this.propMaterial(o.material as THREE.Material, sway) });
      });
      lods.push({ parts, maxDistance: opts.lodDistances?.[i] ?? Infinity });
    }
    if (lods.length === 0) return null;
    lods[lods.length - 1].maxDistance = Infinity;
    return { lods };
  }

  /** Asset material + wind sway + see-through dithering (cached per sway). */
  private propMaterial(source: THREE.Material, sway: number): THREE.Material {
    const key = `${source.uuid}|${sway}`;
    let mat = this.materialCache.get(key);
    if (!mat) {
      mat = applyPropShader(source.clone(), sway, LEAF_MATERIALS.test(source.name), CROWN_MATERIALS.test(source.name));
      mat.side = THREE.DoubleSide;
      this.materialCache.set(key, mat);
    }
    return mat;
  }
}
