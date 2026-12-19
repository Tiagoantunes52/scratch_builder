import * as THREE from 'three';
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
}

export interface LayerOptions {
  /** Side of a chunk in metres. Chunks are culled and LOD'd as a unit. */
  chunkSize?: number;
  /** Chunks further than this are not drawn. */
  drawDistance?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /**
   * Cast shadows with this (cheaper) LOD instead of the one being drawn, so
   * detailed near models don't cost twice.
   */
  shadowLod?: number;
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
  lod: number;
  dirty: boolean;
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Many copies of one model (trees, grass, rocks), split into spatial chunks.
 * Each chunk picks a level of detail from its distance to the camera and is
 * hidden past the draw distance, so big islands stay cheap to draw.
 * Individual instances can be hidden (e.g. a chopped tree).
 */
export class InstancedLayer {
  readonly group = new THREE.Group();
  private chunks: Chunk[] = [];
  private chunkOf: Chunk[] = [];
  private hidden: Uint8Array;
  private drawDistance: number;

  constructor(
    private readonly model: Model,
    private readonly items: InstanceSpec[],
    opts: LayerOptions = {},
  ) {
    const size = opts.chunkSize ?? 64;
    this.drawDistance = opts.drawDistance ?? Infinity;
    this.hidden = new Uint8Array(items.length);
    this.group.name = opts.name ?? 'instances';

    const byKey = new Map<string, Chunk>();
    items.forEach((it, i) => {
      const cx = Math.floor(it.x / size);
      const cz = Math.floor(it.z / size);
      const key = `${cx},${cz}`;
      let chunk = byKey.get(key);
      if (!chunk) {
        chunk = { minX: cx * size, maxX: (cx + 1) * size, minZ: cz * size, maxZ: (cz + 1) * size, items: [], meshes: [], shadowMeshes: [], lod: -2, dirty: true };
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
    for (const chunk of this.chunks) {
      const dx = Math.max(chunk.minX - camera.x, 0, camera.x - chunk.maxX);
      const dz = Math.max(chunk.minZ - camera.z, 0, camera.z - chunk.maxZ);
      const d = Math.hypot(dx, dz) / modelDetail.scale;
      let lod = -1;
      if (d <= this.drawDistance) {
        lod = this.model.lods.findIndex((l) => d <= l.maxDistance);
        if (lod < 0) lod = this.model.lods.length - 1;
      }
      if (lod !== chunk.lod || chunk.dirty) this.rebuild(chunk, lod);
    }
  }

  private rebuild(chunk: Chunk, lod: number) {
    chunk.lod = lod;
    chunk.dirty = false;
    chunk.meshes.forEach((parts, l) => {
      for (const mesh of parts) {
        if (l === lod) this.fill(chunk, mesh);
        else mesh.visible = false;
      }
    });
    for (const mesh of chunk.shadowMeshes) {
      if (lod >= 0) this.fill(chunk, mesh);
      else mesh.visible = false;
    }
  }

  private fill(chunk: Chunk, mesh: THREE.InstancedMesh) {
    let n = 0;
    for (const i of chunk.items) {
      if (this.hidden[i]) continue;
      const it = this.items[i];
      tmpQ.setFromAxisAngle(UP, it.rot);
      tmpS.setScalar(it.scale);
      mesh.setMatrixAt(n++, tmpM.compose(tmpP.set(it.x, it.y, it.z), tmpQ, tmpS));
    }
    mesh.count = n;
    mesh.visible = n > 0;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }
}
