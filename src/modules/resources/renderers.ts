import * as THREE from 'three';
import type { NodeDef } from '../../content/types';
import type { WorldService } from '../../services';
import { InstancedLayer } from '../../world/InstancedLayer';
import { getModel } from '../../world/models/registry';

export interface NodeInstance {
  id: number;
  def: NodeDef;
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
  removed: boolean;
  usesLeft: number;
  refillAt: number | null;
  respawnAt: number | null;
  colliderId: number | null;
  /** Index inside this node type's renderer. */
  slot: number;
}

export interface NodeRenderer {
  setVisible(node: NodeInstance, visible: boolean): void;
  /** Called when uses run out / refill (e.g. hide a fished-out school). */
  setDepleted?(node: NodeInstance, depleted: boolean): void;
  update?(dt: number, time: number): void;
}

export interface NodeRenderContext {
  scene: THREE.Scene;
  camera: THREE.Camera;
  world: WorldService;
}

export type NodeRendererFactory = (def: NodeDef, nodes: NodeInstance[], ctx: NodeRenderContext) => NodeRenderer;

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpS = new THREE.Vector3();
const tmpP = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

/** 0..1 from a position: the same spot always gives the same number. */
function positionHash(x: number, z: number): number {
  let h = Math.imul(Math.round(x * 100), 374761393) + Math.imul(Math.round(z * 100), 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Which of the node type's models (see NodeDef.models) this node uses. */
export function modelIndexFor(def: NodeDef, x: number, z: number): number {
  const models = def.models;
  if (!models || models.length < 2) return 0;
  const total = models.reduce((sum, m) => sum + (m.weight ?? 1), 0);
  let r = positionHash(x, z) * total;
  for (let i = 0; i < models.length; i++) {
    r -= models[i].weight ?? 1;
    if (r < 0) return i;
  }
  return models.length - 1;
}

/**
 * Default: the node type's model (placeholder or loaded asset, with LODs)
 * drawn as chunked instances, one set per model when the type has several.
 */
const instanced: NodeRendererFactory = (def, nodes, ctx) => {
  const keys = def.models?.map((m) => m.model) ?? [def.model];
  const groups: NodeInstance[][] = keys.map(() => []);
  // node slot → [which model, index in that model's layer]
  const where = new Map<number, [number, number]>();
  for (const n of nodes) {
    const k = modelIndexFor(def, n.x, n.z);
    where.set(n.slot, [k, groups[k].length]);
    groups[k].push(n);
  }
  const layers = keys.map((key, k) => {
    if (!groups[k].length) return null;
    const model = getModel(key, def.sway ?? 0, def.model);
    const detailed = model.lods.length > 1;
    const layer = new InstancedLayer(model, groups[k], {
      castShadow: !!def.castShadow,
      // Detailed assets: small chunks so only nearby ones use the heavy LOD,
      // and shadows always come from the lightest LOD.
      chunkSize: detailed ? 32 : 64,
      // Trees and rocks, not the small things.
      reflect: !!def.castShadow,
      shadowLod: detailed ? model.lods.length - 1 : undefined,
      name: keys.length > 1 ? `nodes:${def.id}:${key}` : `nodes:${def.id}`,
    });
    ctx.scene.add(layer.group);
    return layer;
  });
  return {
    setVisible: (n, visible) => {
      const [k, i] = where.get(n.slot)!;
      layers[k]!.setVisible(i, visible);
    },
    update: () => {
      for (const layer of layers) layer?.update(ctx.camera.position);
    },
  };
};

/** Small schools of fish circling at the water surface. */
const fish: NodeRendererFactory = (def, nodes, ctx) => {
  const perSchool = 6;
  const part = getModel(def.model).lods[0].parts[0];
  const mesh = new THREE.InstancedMesh(part.geometry, part.material, Math.max(1, nodes.length * perSchool));
  mesh.frustumCulled = false;
  ctx.scene.add(mesh);
  const hidden = new Set<number>();
  const dir = new THREE.Vector3();
  return {
    setVisible(n, visible) {
      if (visible) hidden.delete(n.slot);
      else hidden.add(n.slot);
    },
    setDepleted(n, depleted) {
      this.setVisible(n, !depleted);
    },
    update(_dt, time) {
      const level = ctx.world.waterLevel();
      for (const n of nodes) {
        const show = !hidden.has(n.slot);
        const surface = Math.max(level - 0.3, n.y + 0.15);
        for (let k = 0; k < perSchool; k++) {
          const i = n.slot * perSchool + k;
          if (!show) {
            mesh.setMatrixAt(i, HIDDEN);
            continue;
          }
          const speed = 0.6 + (k % 3) * 0.12;
          const a = time * speed + (k / perSchool) * Math.PI * 2 + n.rot;
          const r = 0.9 + Math.sin(time * 0.7 + k) * 0.35;
          tmpP.set(n.x + Math.cos(a) * r, surface - (k % 2) * 0.12, n.z + Math.sin(a) * r);
          dir.set(-Math.sin(a), 0, Math.cos(a));
          tmpQ.setFromAxisAngle(UP, Math.atan2(-dir.z, dir.x));
          tmpS.setScalar(0.9 + (k % 3) * 0.15);
          mesh.setMatrixAt(i, tmpM.compose(tmpP, tmpQ, tmpS));
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
};

const RENDERERS: Record<string, NodeRendererFactory> = { instanced, fish };

/** Add a custom way of drawing a node type (animated, special effects, …). */
export function registerNodeRenderer(key: string, factory: NodeRendererFactory): void {
  RENDERERS[key] = factory;
}

export function getNodeRenderer(key: string): NodeRendererFactory {
  const f = RENDERERS[key];
  if (!f) throw new Error(`Unknown node renderer "${key}"`);
  return f;
}
