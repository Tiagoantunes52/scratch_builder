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

/**
 * Default: the node type's model (placeholder or loaded asset, with LODs)
 * drawn as chunked instances.
 */
const instanced: NodeRendererFactory = (def, nodes, ctx) => {
  const model = getModel(def.model, def.sway ?? 0);
  const detailed = model.lods.length > 1;
  const layer = new InstancedLayer(model, nodes, {
    castShadow: !!def.castShadow,
    // Detailed assets: small chunks so only nearby ones use the heavy LOD,
    // and shadows always come from the lightest LOD.
    chunkSize: detailed ? 32 : 64,
    shadowLod: detailed ? model.lods.length - 1 : undefined,
    name: `nodes:${def.id}`,
  });
  ctx.scene.add(layer.group);
  return {
    setVisible: (n, visible) => layer.setVisible(n.slot, visible),
    update: () => layer.update(ctx.camera.position),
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
