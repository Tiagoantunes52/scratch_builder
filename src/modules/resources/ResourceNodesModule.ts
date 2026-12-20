import * as THREE from 'three';
import type { NodeActionDef, YieldDef } from '../../content/types';
import type { GameContext, GameModule } from '../../core/Module';
import { createRng, hashString } from '../../core/rng';
import {
  Tokens,
  type InventoryService,
  type NeedsService,
  type PlayerService,
  type TimeService,
  type UIService,
  type WorldService,
} from '../../services';
import type { Interactable, InteractionOption } from '../interaction/types';
import { getNodeRenderer, type NodeInstance, type NodeRenderer } from './renderers';

interface NodeStateSave {
  removed: boolean;
  usesLeft: number;
  refillAt: number | null;
  respawnAt: number | null;
}

const GRID = 8;

/**
 * Every gatherable thing in the world. Node layout comes from the island seed;
 * only nodes that changed are saved.
 */
export class ResourceNodesModule implements GameModule {
  readonly id = 'resources';
  private ctx!: GameContext;
  private world!: WorldService;
  private time!: TimeService;
  private inventory!: InventoryService;
  private needs!: NeedsService;
  private player!: PlayerService;
  private ui!: UIService;
  private nodes: NodeInstance[] = [];
  private renderers = new Map<string, NodeRenderer>();
  private grid = new Map<string, NodeInstance[]>();
  private changed = new Set<number>();
  private rng = createRng(1);
  private checkTimer = 0;
  private elapsed = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.world = ctx.services.get(Tokens.world);
    this.time = ctx.services.get(Tokens.time);
    this.rng = createRng(ctx.state.seed ^ hashString('yields') ^ Date.now());

    const byType = new Map<string, NodeInstance[]>();
    this.world.island.nodes.forEach((p, id) => {
      const def = ctx.content.nodes.get(p.type);
      const list = byType.get(def.id) ?? [];
      const node: NodeInstance = {
        id,
        def,
        x: p.x,
        y: p.y,
        z: p.z,
        rot: p.rot,
        scale: p.scale,
        removed: false,
        usesLeft: def.uses ?? 1,
        refillAt: null,
        respawnAt: null,
        colliderId: null,
        slot: list.length,
      };
      list.push(node);
      byType.set(def.id, list);
      this.nodes.push(node);
      const key = this.cellKey(p.x, p.z);
      if (!this.grid.has(key)) this.grid.set(key, []);
      this.grid.get(key)!.push(node);
    });

    for (const [type, list] of byType) {
      const def = ctx.content.nodes.get(type);
      this.renderers.set(type, getNodeRenderer(def.renderer ?? 'instanced')(def, list, { scene: ctx.scene, camera: ctx.camera, world: this.world }));
    }
  }

  load(data: unknown): void {
    const d = data as Record<string, NodeStateSave> | undefined;
    if (!d) return;
    for (const [id, s] of Object.entries(d)) {
      const node = this.nodes[Number(id)];
      if (!node) continue;
      node.removed = !!s.removed;
      node.usesLeft = s.usesLeft;
      node.refillAt = s.refillAt;
      node.respawnAt = s.respawnAt;
      this.changed.add(node.id);
    }
  }

  start(ctx: GameContext): void {
    this.inventory = ctx.services.get(Tokens.inventory);
    this.needs = ctx.services.get(Tokens.needs);
    this.player = ctx.services.get(Tokens.player);
    this.ui = ctx.services.get(Tokens.ui);
    for (const n of this.nodes) {
      if (n.removed) this.renderers.get(n.def.id)!.setVisible(n, false);
      else this.addCollider(n);
      if (this.isDepleted(n)) this.renderers.get(n.def.id)!.setDepleted?.(n, true);
    }
    ctx.services.get(Tokens.interaction).addProvider({ candidates: (o, r) => this.candidates(o, r) });
  }

  save(): Record<number, NodeStateSave> {
    const out: Record<number, NodeStateSave> = {};
    for (const id of this.changed) {
      const n = this.nodes[id];
      out[id] = { removed: n.removed, usesLeft: n.usesLeft, refillAt: n.refillAt, respawnAt: n.respawnAt };
    }
    return out;
  }

  /** Undo functions for the shade each standing tree or rock casts. */
  private readonly shade = new Map<number, () => void>();

  private cellKey(x: number, z: number) {
    return `${Math.floor(x / GRID)},${Math.floor(z / GRID)}`;
  }

  private addCollider(n: NodeInstance) {
    const c = n.def.collider;
    if (!c || n.colliderId !== null) return;
    // Trees shade the ground under their crown, rocks just around their foot.
    const tree = c.height > 3;
    this.shade.set(n.id, this.world.addShade(n.x, n.z, (tree ? 3.4 : c.radius * 2) * n.scale, tree ? 0.42 : 0.5));
    n.colliderId = this.world.physics.add(
      { kind: 'circle', x: n.x, z: n.z, r: c.radius * n.scale, yMin: n.y - 0.5, yMax: n.y + c.height * n.scale },
      `node:${n.id}`,
    );
  }

  private removeCollider(n: NodeInstance) {
    if (n.colliderId === null) return;
    this.world.physics.remove(n.colliderId);
    this.shade.get(n.id)?.();
    this.shade.delete(n.id);
    n.colliderId = null;
  }

  private isDepleted(n: NodeInstance) {
    return n.def.uses !== undefined && n.usesLeft <= 0;
  }

  private candidates(origin: THREE.Vector3, radius: number): Interactable[] {
    const out: Interactable[] = [];
    const r = Math.ceil(radius / GRID);
    const cx = Math.floor(origin.x / GRID);
    const cz = Math.floor(origin.z / GRID);
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        for (const n of this.grid.get(`${cx + dx},${cz + dz}`) ?? []) {
          if (n.removed) continue;
          // Trees are big: measure from the trunk edge, not the centre.
          const reach = radius + (n.def.collider?.radius ?? 0) * n.scale;
          if (Math.hypot(n.x - origin.x, n.z - origin.z) > reach) continue;
          if (Math.abs(n.y - origin.y) > 3.5 && n.def.renderer !== 'fish') continue;
          out.push({
            key: `node:${n.id}`,
            title: n.def.name,
            position: new THREE.Vector3(n.x, Math.max(n.y, this.world.waterLevel() - 0.2), n.z),
            options: n.def.actions.map((a) => this.option(n, a)),
          });
        }
      }
    }
    return out;
  }

  private option(n: NodeInstance, a: NodeActionDef): InteractionOption {
    let available = true;
    let reason: string | undefined;
    let duration = a.duration;
    if (!a.infinite && !a.removesNode && this.isDepleted(n)) {
      available = false;
      reason = 'nothing left, grows back later';
    }
    if (a.requiresExposed && n.y < this.world.waterLevel() - 0.03) {
      available = false;
      reason = 'underwater, wait for low tide';
    }
    if (a.tool) {
      const tool = this.inventory.bestTool(a.tool.type);
      if (!tool || tool.tier < a.tool.tier) {
        available = false;
        reason = `needs ${this.ctx.content.toolName(a.tool.type, a.tool.tier)}`;
      } else {
        duration /= 1 + 0.5 * (tool.tier - a.tool.tier);
      }
    }
    if (available && a.yields?.length && !a.yields.some((y) => this.inventory.canFit(y.item, 1))) {
      available = false;
      reason = 'your bag is full';
    }
    return { label: a.label, available, reason, duration, anim: a.anim ?? 'gather', perform: () => this.perform(n, a) };
  }

  private rollCount(y: YieldDef): number {
    if ((y.chance ?? 1) < 1 && this.rng() > (y.chance ?? 1)) return 0;
    if (Array.isArray(y.count)) return y.count[0] + Math.floor(this.rng() * (y.count[1] - y.count[0] + 1));
    return y.count;
  }

  private perform(n: NodeInstance, a: NodeActionDef) {
    if (n.removed) return;
    let lost = 0;
    for (const y of a.yields ?? []) {
      const count = this.rollCount(y);
      if (count > 0) lost += this.inventory.give(y.item, count);
    }
    if (lost > 0) this.ui.toast('Your bag is full, some items were left behind.', 'warn');
    if (a.effects) this.needs.apply(a.effects);
    this.ctx.events.emit('node:action', { node: n.def.id, action: a.id, nodeId: n.id });

    const now = this.time.totalHours;
    const renderer = this.renderers.get(n.def.id)!;
    if (a.removesNode) {
      n.removed = true;
      n.respawnAt = now + (n.def.respawnHours ?? 48);
      this.removeCollider(n);
      renderer.setVisible(n, false);
      this.changed.add(n.id);
    } else if (!a.infinite && n.def.uses !== undefined) {
      n.usesLeft -= 1;
      if (n.usesLeft <= 0) {
        n.refillAt = now + (n.def.refillHours ?? 24);
        renderer.setDepleted?.(n, true);
      }
      this.changed.add(n.id);
    }
  }

  update(dt: number): void {
    this.elapsed += dt;
    for (const r of this.renderers.values()) r.update?.(dt, this.elapsed);

    this.checkTimer += dt;
    if (this.checkTimer < 1) return;
    this.checkTimer = 0;
    const now = this.time.totalHours;
    const p = this.player.position;
    for (const id of this.changed) {
      const n = this.nodes[id];
      const renderer = this.renderers.get(n.def.id)!;
      if (n.removed && n.respawnAt !== null && now >= n.respawnAt) {
        // Don't grow a tree on top of the player or a building.
        const blocked =
          Math.hypot(p.x - n.x, p.z - n.z) < 2 ||
          this.world.physics.overlapsCircle(n.x, n.z, (n.def.collider?.radius ?? 0.3) * n.scale, n.y, n.y + 2, (o) => !o?.startsWith('piece:'));
        if (!blocked) {
          n.removed = false;
          n.respawnAt = null;
          n.usesLeft = n.def.uses ?? 1;
          this.addCollider(n);
          renderer.setVisible(n, true);
          renderer.setDepleted?.(n, false);
        }
      }
      if (!n.removed && n.refillAt !== null && now >= n.refillAt) {
        n.refillAt = null;
        n.usesLeft = n.def.uses ?? 1;
        renderer.setDepleted?.(n, false);
      }
    }
  }
}
