import type * as RAPIER_TYPES from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { HeightField } from './HeightField';

/**
 * Physics, powered by Rapier (https://rapier.rs).
 *
 * Game code describes static colliders with the simple shapes below; this
 * class turns them into Rapier colliders. The terrain is a Rapier heightfield
 * built from the same heights as the visible mesh (same triangle split), and
 * the player moves with Rapier's character controller.
 *
 * Call `initPhysics()` once before creating a PhysicsWorld. It downloads the
 * physics engine (WebAssembly, ~2 MB) as a separate file, so the start screen
 * doesn't wait for it.
 */

declare namespace RAPIER {
  export type World = RAPIER_TYPES.World;
  export type Collider = RAPIER_TYPES.Collider;
  export type ColliderDesc = RAPIER_TYPES.ColliderDesc;
  export type RigidBody = RAPIER_TYPES.RigidBody;
  export type Shape = RAPIER_TYPES.Shape;
  export type Vector = RAPIER_TYPES.Vector;
  export type KinematicCharacterController = RAPIER_TYPES.KinematicCharacterController;
}
let RAPIER: typeof RAPIER_TYPES.default;

export async function initPhysics(): Promise<void> {
  if (RAPIER) return;
  const mod = await import('@dimforge/rapier3d-compat');
  await mod.default.init();
  RAPIER = mod.default;
}

/** Upright cylinder (tree trunks, posts, rocks). */
export interface CircleShape {
  kind: 'circle';
  x: number;
  z: number;
  r: number;
  yMin: number;
  yMax: number;
}

/** Axis-aligned box (walls, decks). Its top can be walked on. */
export interface BoxShape {
  kind: 'box';
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/** Walkable slope over a rectangle, rising along `axis` in direction `dir`. */
export interface RampShape {
  kind: 'ramp';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  yLow: number;
  yHigh: number;
  axis: 'x' | 'z';
  dir: 1 | -1;
}

/** Any solid surface given as triangles in world coordinates (large rocks). */
export interface MeshShape {
  kind: 'mesh';
  vertices: Float32Array;
  indices: Uint32Array;
}

export type Shape = CircleShape | BoxShape | RampShape | MeshShape;

export interface RayHit {
  point: THREE.Vector3;
  distance: number;
  /** What was hit; undefined for the terrain. */
  collider?: { owner?: string };
}

/** Owner predicate: return true to ignore a collider. */
export type OwnerFilter = (owner?: string) => boolean;

export function rampHeight(s: RampShape, x: number, z: number): number {
  const t =
    s.axis === 'x'
      ? s.dir > 0
        ? (x - s.minX) / (s.maxX - s.minX)
        : (s.maxX - x) / (s.maxX - s.minX)
      : s.dir > 0
        ? (z - s.minZ) / (s.maxZ - s.minZ)
        : (s.maxZ - z) / (s.maxZ - s.minZ);
  return s.yLow + (s.yHigh - s.yLow) * Math.min(1, Math.max(0, t));
}

const TERRAIN = 'terrain';
const PLAYER = 'player';
/** Aiming ignores trees, rocks and the player by default. */
const ignoreNodesAndPlayer: OwnerFilter = (o) => o === PLAYER || !!o?.startsWith('node:');

export class PhysicsWorld {
  readonly world: RAPIER.World;
  private nextId = 1;
  private colliders = new Map<number, RAPIER.Collider>();
  private owners = new Map<number, string>();
  private dirty = true;

  constructor(private readonly hf: HeightField) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    // Rapier stores heights column by column (x index major); ours are row-major.
    const v = hf.verts;
    const heights = new Float32Array(v * v);
    for (let iz = 0; iz < v; iz++) for (let ix = 0; ix < v; ix++) heights[ix * v + iz] = hf.heights[iz * v + ix];
    const terrain = this.world.createCollider(
      RAPIER.ColliderDesc.heightfield(hf.res, hf.res, heights, { x: hf.size, y: 1, z: hf.size }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES),
    );
    this.owners.set(terrain.handle, TERRAIN);
  }

  /** Add a static collider. Returns an id for remove(). */
  add(shape: Shape, owner?: string): number {
    const desc = toColliderDesc(shape);
    const col = this.world.createCollider(desc);
    const id = this.nextId++;
    this.colliders.set(id, col);
    if (owner) this.owners.set(col.handle, owner);
    this.dirty = true;
    return id;
  }

  remove(id: number): void {
    const col = this.colliders.get(id);
    if (!col) return;
    this.owners.delete(col.handle);
    this.world.removeCollider(col, false);
    this.colliders.delete(id);
    this.dirty = true;
  }

  /** Advance the simulation (once per frame). */
  step(dt: number): void {
    this.world.timestep = Math.min(Math.max(dt, 1 / 240), 1 / 20);
    this.world.step();
    this.dirty = false;
  }

  /** Make newly added or removed colliders visible to queries right away. */
  flush(): void {
    if (!this.dirty) return;
    this.world.step();
    this.dirty = false;
  }

  ownerOf(col: RAPIER.Collider): string | undefined {
    return this.owners.get(col.handle);
  }

  /** Exact terrain height (fast; no physics query needed). */
  terrain(x: number, z: number): number {
    return this.hf.heightAt(x, z);
  }

  raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, ignore: OwnerFilter = ignoreNodesAndPlayer): RayHit | null {
    this.flush();
    const hit = this.world.castRay(new RAPIER.Ray(origin, dir), maxDist, true, undefined, undefined, undefined, undefined, (c) => !ignore(this.owners.get(c.handle)));
    if (!hit) return null;
    const owner = this.owners.get(hit.collider.handle);
    return {
      point: origin.clone().addScaledVector(dir, hit.timeOfImpact),
      distance: hit.timeOfImpact,
      collider: owner === TERRAIN ? undefined : { owner },
    };
  }

  /** Highest surface below `fromY` at (x, z), ignoring trees, rocks and the player. */
  groundHeight(x: number, z: number, fromY = 300): number {
    const hit = this.raycast(new THREE.Vector3(x, fromY, z), new THREE.Vector3(0, -1, 0), fromY + 50);
    return hit ? hit.point.y : this.terrain(x, z);
  }

  /** Owners of colliders (not terrain or player) overlapping an upright cylinder. */
  overlapsCircle(x: number, z: number, r: number, yMin: number, yMax: number, ignore?: OwnerFilter): boolean {
    const half = Math.max(0.01, (yMax - yMin) / 2);
    return this.overlaps(new RAPIER.Cylinder(half, r), { x, y: yMin + half, z }, ignore).length > 0;
  }

  /** Owners of colliders (not terrain or player) overlapping an axis-aligned box. */
  ownersInBox(min: THREE.Vector3Like, max: THREE.Vector3Like, ignore?: OwnerFilter): string[] {
    const half = { x: (max.x - min.x) / 2, y: (max.y - min.y) / 2, z: (max.z - min.z) / 2 };
    return this.overlaps(new RAPIER.Cuboid(half.x, half.y, half.z), { x: min.x + half.x, y: min.y + half.y, z: min.z + half.z }, ignore);
  }

  private overlaps(shape: RAPIER.Shape, pos: RAPIER.Vector, ignore?: OwnerFilter): string[] {
    this.flush();
    const found: string[] = [];
    this.world.intersectionsWithShape(pos, { x: 0, y: 0, z: 0, w: 1 }, shape, (c) => {
      const owner = this.owners.get(c.handle);
      if (owner !== TERRAIN && owner !== PLAYER && !ignore?.(owner)) found.push(owner ?? '');
      return true;
    });
    return found;
  }

  createCharacter(opts: CharacterOptions): CharacterBody {
    return new CharacterBody(this, opts);
  }

  /** Mark the world as changed (queries will sync first). */
  touch(): void {
    this.dirty = true;
  }

  /** Name a collider created outside add() (e.g. the player's). */
  setOwner(col: RAPIER.Collider, owner: string): void {
    this.owners.set(col.handle, owner);
  }

  get size(): number {
    return this.colliders.size;
  }
}

function toColliderDesc(s: Shape): RAPIER.ColliderDesc {
  switch (s.kind) {
    case 'circle': {
      const half = Math.max(0.01, (s.yMax - s.yMin) / 2);
      return RAPIER.ColliderDesc.cylinder(half, s.r).setTranslation(s.x, s.yMin + half, s.z);
    }
    case 'box': {
      const hx = (s.maxX - s.minX) / 2;
      const hy = (s.maxY - s.minY) / 2;
      const hz = (s.maxZ - s.minZ) / 2;
      return RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(s.minX + hx, s.minY + hy, s.minZ + hz);
    }
    case 'ramp': {
      // A wedge: the walkable slope on top, a flat underside.
      const bottom = Math.min(s.yLow, s.yHigh) - 0.15;
      const pts: number[] = [];
      for (const x of [s.minX, s.maxX]) {
        for (const z of [s.minZ, s.maxZ]) pts.push(x, rampHeight(s, x, z), z, x, bottom, z);
      }
      const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      if (!desc) throw new Error('Could not build ramp collider');
      return desc;
    }
    case 'mesh':
      // FIX_INTERNAL_EDGES: no snagging on the seams between triangles.
      return RAPIER.ColliderDesc.trimesh(s.vertices, s.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES);
  }
}

export interface CharacterOptions {
  radius: number;
  height: number;
  /** Highest ledge the character walks up without jumping. */
  stepHeight: number;
  /** Steepest slope the character can walk up, in degrees. */
  maxSlopeDeg: number;
}

/**
 * The player's body: a capsule moved by Rapier's kinematic character
 * controller, which handles slopes, steps, sliding along walls and staying
 * glued to the ground when walking downhill. Positions are at the feet.
 */
export class CharacterBody {
  readonly feet = new THREE.Vector3();
  grounded = false;
  private body: RAPIER.RigidBody;
  private collider: RAPIER.Collider;
  private controller: RAPIER.KinematicCharacterController;
  private centerOffset: number;
  private target = new THREE.Vector3();

  constructor(
    private readonly physics: PhysicsWorld,
    opts: CharacterOptions,
  ) {
    const world = physics.world;
    const halfHeight = Math.max(0.05, opts.height / 2 - opts.radius);
    this.centerOffset = halfHeight + opts.radius;
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(halfHeight, opts.radius), this.body);
    // Named so queries (aiming, placement checks) can skip the player.
    physics.setOwner(this.collider, PLAYER);

    this.controller = world.createCharacterController(0.02);
    this.controller.setUp({ x: 0, y: 1, z: 0 });
    this.controller.setMaxSlopeClimbAngle((opts.maxSlopeDeg * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle(((opts.maxSlopeDeg + 4) * Math.PI) / 180);
    this.controller.enableAutostep(opts.stepHeight, 0.15, false);
    this.controller.enableSnapToGround(0.45);
    this.controller.setSlideEnabled(true);
    this.controller.setApplyImpulsesToDynamicBodies(true);
  }

  teleport(x: number, y: number, z: number): void {
    this.feet.set(x, y, z);
    const c = { x, y: y + this.centerOffset, z };
    this.body.setTranslation(c, true);
    this.body.setNextKinematicTranslation(c);
    this.physics.touch();
  }

  /** Move by a desired offset; collisions decide what actually happens. */
  move(dx: number, dy: number, dz: number, snapToGround = true): THREE.Vector3 {
    if (snapToGround) this.controller.enableSnapToGround(0.45);
    else this.controller.disableSnapToGround();
    this.physics.flush();
    this.controller.computeColliderMovement(this.collider, { x: dx, y: dy, z: dz }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    this.target.set(this.feet.x + m.x, this.feet.y + m.y, this.feet.z + m.z);
    this.body.setNextKinematicTranslation({ x: this.target.x, y: this.target.y + this.centerOffset, z: this.target.z });
    const moved = new THREE.Vector3(m.x, m.y, m.z);
    this.feet.copy(this.target);
    return moved;
  }
}
