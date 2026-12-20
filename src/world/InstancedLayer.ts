import * as THREE from 'three';
import { REFLECTION_LAYER } from '../core/layers';
import type { Model } from './models/registry';

/**
 * Objects only on this layer are invisible to the main camera but still
 * drawn into the sun's shadow map (DayNightRig enables it there). Used for
 * cheap shadow stand-ins of detailed models.
 */
export const SHADOW_PROXY_LAYER = 1;

/**
 * Graphics quality: scales every layer's LOD and draw distances. Below 1,
 * models switch to their lighter version, and small plants vanish, sooner.
 */
export const modelDetail = { scale: 1 };

export interface InstanceSpec {
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
  /** Which way is up for it, if not straight up: the ground's normal. */
  up?: readonly [number, number, number];
}

export interface LayerOptions {
  /** Side of a chunk in metres. Chunks are culled as a unit. */
  chunkSize?: number;
  /** Instances further than this are not drawn. */
  drawDistance?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /**
   * Cast shadows with this (cheaper) LOD instead of the one being drawn, so
   * detailed near models don't cost twice.
   */
  shadowLod?: number;
  /** Also show in the sea's reflection (big things only: it costs a second draw). */
  reflect?: boolean;
  name?: string;
}

interface Chunk {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  items: number[];
  /** meshes[lod][part] */
  meshes: THREE.InstancedMesh[][];
  /** Invisible shadow casters (see LayerOptions.shadowLod). */
  shadowMeshes: THREE.InstancedMesh[];
  /** The LOD all instances share; MIXED when they differ, HIDDEN when none is drawn. */
  lod: number;
  dirty: boolean;
  /** Camera position at the last rebuild. */
  builtX: number;
  builtZ: number;
}

const HIDDEN = -1;
const MIXED = -2;
const UNBUILT = -3;
/** Look at the instances of a mixed chunk again after the camera has moved this far, in metres. */
const RECHECK = 2;
/** Go this much past a limit before switching, so nothing flickers between two LODs. */
const MARGIN = 0.06;

/** LOD for a distance: the index into `limits` (each LOD's maximum distance), or -1 past the draw distance. */
export function pickLod(distance: number, limits: readonly number[], drawDistance: number, previous = UNBUILT): number {
  const at = (d: number) => {
    if (d > drawDistance) return HIDDEN;
    const lod = limits.findIndex((max) => d <= max);
    return lod < 0 ? limits.length - 1 : lod;
  };
  // Keep the previous choice while it's still right for a slightly nearer or further spot.
  if (previous >= HIDDEN && (at(distance * (1 - MARGIN)) === previous || at(distance * (1 + MARGIN)) === previous)) return previous;
  return at(distance);
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpTilt = new THREE.Quaternion();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Many copies of one model (trees, grass, rocks), split into spatial chunks.
 * Every instance picks a level of detail from its distance to the camera and
 * is hidden past the draw distance, so big islands stay cheap to draw. Chunks
 * whose instances all agree, which is most of them, need no work per frame.
 * Individual instances can be hidden (e.g. a chopped tree).
 */
export class InstancedLayer {
  readonly group = new THREE.Group();
  private chunks: Chunk[] = [];
  private chunkOf: Chunk[] = [];
  private hidden: Uint8Array;
  private drawDistance: number;
  private readonly limits: number[];
  private readonly lods: Int8Array;
  private detail = modelDetail.scale;

  constructor(
    model: Model,
    private readonly items: InstanceSpec[],
    opts: LayerOptions = {},
  ) {
    const size = opts.chunkSize ?? 64;
    this.drawDistance = opts.drawDistance ?? Infinity;
    this.hidden = new Uint8Array(items.length);
    this.limits = model.lods.map((l) => l.maxDistance);
    this.lods = new Int8Array(items.length).fill(UNBUILT);
    this.group.name = opts.name ?? 'instances';

    const byKey = new Map<string, Chunk>();
    items.forEach((it, i) => {
      const cx = Math.floor(it.x / size);
      const cz = Math.floor(it.z / size);
      const key = `${cx},${cz}`;
      let chunk = byKey.get(key);
      if (!chunk) {
        chunk = { minX: cx * size, maxX: (cx + 1) * size, minZ: cz * size, maxZ: (cz + 1) * size, items: [], meshes: [], shadowMeshes: [], lod: UNBUILT, dirty: true, builtX: 0, builtZ: 0 };
        byKey.set(key, chunk);
        this.chunks.push(chunk);
      }
      chunk.items.push(i);
      this.chunkOf[i] = chunk;
    });

    const proxyLod = opts.castShadow && opts.shadowLod !== undefined ? model.lods[opts.shadowLod] : undefined;
    const make = (part: { geometry: THREE.BufferGeometry; material: THREE.Material }, count: number, castShadow: boolean) => {
      const mesh = new THREE.InstancedMesh(part.geometry, part.material, count);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = opts.receiveShadow ?? true;
      mesh.visible = false;
      mesh.count = 0;
      if (opts.reflect) mesh.layers.enable(REFLECTION_LAYER);
      this.group.add(mesh);
      return mesh;
    };
    for (const chunk of this.chunks) {
      chunk.meshes = model.lods.map((lod) => lod.parts.map((part) => make(part, chunk.items.length, !!opts.castShadow && !proxyLod)));
      if (proxyLod) {
        chunk.shadowMeshes = proxyLod.parts.map((part) => {
          const mesh = make(part, chunk.items.length, true);
          mesh.layers.set(SHADOW_PROXY_LAYER);
          return mesh;
        });
      }
    }
  }

  setVisible(index: number, visible: boolean): void {
    const v = visible ? 0 : 1;
    if (this.hidden[index] === v) return;
    this.hidden[index] = v;
    this.chunkOf[index].dirty = true;
  }

  /** Call every frame (cheap): picks LODs and rebuilds chunks that changed. */
  update(camera: THREE.Vector3): void {
    if (this.detail !== modelDetail.scale) {
      this.detail = modelDetail.scale;
      for (const chunk of this.chunks) chunk.dirty = true;
    }
    const pick = (d: number) => pickLod(d, this.limits, this.drawDistance);
    for (const chunk of this.chunks) {
      // Distance to the chunk's nearest and furthest point.
      const near = Math.hypot(Math.max(chunk.minX - camera.x, 0, camera.x - chunk.maxX), Math.max(chunk.minZ - camera.z, 0, camera.z - chunk.maxZ));
      const far = Math.hypot(Math.max(camera.x - chunk.minX, chunk.maxX - camera.x), Math.max(camera.z - chunk.minZ, chunk.maxZ - camera.z));
      const nearest = pick((near / modelDetail.scale) * (1 - MARGIN));
      const furthest = pick((far / modelDetail.scale) * (1 + MARGIN));
      const lod = nearest === furthest ? nearest : MIXED;
      const moved = lod === MIXED && Math.hypot(camera.x - chunk.builtX, camera.z - chunk.builtZ) > RECHECK;
      if (lod !== chunk.lod || chunk.dirty || moved) this.rebuild(chunk, lod, camera);
    }
  }

  private rebuild(chunk: Chunk, lod: number, camera: THREE.Vector3) {
    let changed = chunk.dirty || chunk.lod === UNBUILT;
    chunk.lod = lod;
    chunk.dirty = false;
    chunk.builtX = camera.x;
    chunk.builtZ = camera.z;
    for (const i of chunk.items) {
      const it = this.items[i];
      const own = lod === MIXED ? pickLod(Math.hypot(it.x - camera.x, it.z - camera.z) / modelDetail.scale, this.limits, this.drawDistance, this.lods[i]) : lod;
      if (own !== this.lods[i]) changed = true;
      this.lods[i] = own;
    }
    if (!changed) return;
    chunk.meshes.forEach((parts, l) => {
      for (const mesh of parts) this.fill(chunk, mesh, (i) => this.lods[i] === l);
    });
    for (const mesh of chunk.shadowMeshes) this.fill(chunk, mesh, (i) => this.lods[i] !== HIDDEN);
  }

  private fill(chunk: Chunk, mesh: THREE.InstancedMesh, wanted: (item: number) => boolean) {
    let n = 0;
    for (const i of chunk.items) {
      if (this.hidden[i] || !wanted(i)) continue;
      const it = this.items[i];
      tmpQ.setFromAxisAngle(UP, it.rot);
      if (it.up) tmpQ.premultiply(tmpTilt.setFromUnitVectors(UP, tmpP.set(...it.up)));
      tmpS.setScalar(it.scale);
      mesh.setMatrixAt(n++, tmpM.compose(tmpP.set(it.x, it.y, it.z), tmpQ, tmpS));
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (!n) return;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }
}
