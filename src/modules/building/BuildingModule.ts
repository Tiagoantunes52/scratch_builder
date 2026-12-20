import * as THREE from 'three';
import { drawAsOverlay, showInReflection } from '../../core/layers';
import type { BuildableDef } from '../../content/types';
import type { GameContext, GameModule } from '../../core/Module';
import {
  Tokens,
  type BuildingService,
  type CraftingService,
  type InventoryService,
  type NeedsService,
  type PlayerService,
  type ProgressionService,
  type TimeService,
  type UIService,
  type WeatherService,
  type WorldService,
} from '../../services';
import type { LightSource } from '../../world/LightPool';
import type { RoofSpot } from '../../world/Rain';
import { ghostMaterials } from '../../world/materials';
import { buildPiece, type PieceBuild, type PieceConfig, type PieceParams, WORN_OUT } from '../../world/models/pieces';
import type { Interactable, InteractionOption } from '../interaction/types';
import { BuildGrid, type Cell } from './BuildGrid';
import { collectRain, repairCost, soakFire, wearThatch } from './rain';
import { getPlacementStrategy, type Placement } from './placement';

interface PieceRecord {
  uid: number;
  def: string;
  x: number;
  y: number;
  z: number;
  rot: number;
  params: PieceParams;
  cell?: Cell;
  edge?: string;
  outward?: Cell;
  /** A fire the rain has put out. */
  out?: boolean;
  /** Drinks collected in a rain catcher. */
  water?: number;
  /** 0..1: how much storms have worn the thatch. */
  wear?: number;
}

interface LivePiece {
  record: PieceRecord;
  def: BuildableDef;
  object: THREE.Object3D;
  colliders: number[];
  fire?: THREE.Object3D;
  water?: PieceBuild['water'];
  /** 0..1: how close the rain is to putting this fire out. */
  soaked: number;
  light?: LightSource;
  unlight?: () => void;
  /** Lets grass and plants grow back when the piece is removed. */
  unclear?: () => void;
  unshade?: () => void;
}

interface BuildingSave {
  nextUid: number;
  pieces: PieceRecord[];
}

const STATION_INTERACT_RADIUS = 2.8;
/** Thatch less worn than this isn't worth repairing yet. */
const REPAIR_FROM = 0.2;

const wornStage = (r: PieceRecord) => Math.floor((r.wear ?? 0) * WORN_OUT);

/**
 * Build mode (ghost preview, snapping, placing, deconstructing) and every
 * placed structure: colliders, campfire light, and their interactions.
 */
export class BuildingModule implements GameModule, BuildingService {
  readonly id = 'building';
  selected: string | null = null;
  status: { name: string; valid: boolean; reason?: string } | null = null;

  private ctx!: GameContext;
  private world!: WorldService;
  private grid!: BuildGrid;
  private pieceCfg!: PieceConfig;
  private pieces = new Map<number, LivePiece>();
  private nextUid = 1;
  private pending: PieceRecord[] = [];

  private inventory!: InventoryService;
  private progression!: ProgressionService;
  private player!: PlayerService;
  private time!: TimeService;
  private needs!: NeedsService;
  private crafting!: CraftingService;
  private ui!: UIService;

  private ghost: THREE.Object3D | null = null;
  private ghostSignature = '';
  private userRot = 0;
  private raycaster = new THREE.Raycaster();
  private t = 0;
  private weather?: WeatherService;
  /** Game time up to which rain has been counted. */
  private rainedUntil = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.world = ctx.services.get(Tokens.world);
    this.grid = new BuildGrid(ctx.config.building.cellSize);
    this.pieceCfg = { cellSize: ctx.config.building.cellSize, wallHeight: ctx.config.building.wallHeight };
    ctx.services.provide(Tokens.building, this);
  }

  load(data: unknown): void {
    const d = data as BuildingSave | undefined;
    if (!d) return;
    this.nextUid = d.nextUid ?? 1;
    this.pending = (d.pieces ?? []).filter((p) => this.ctx.content.buildables.has(p.def));
  }

  start(ctx: GameContext): void {
    this.inventory = ctx.services.get(Tokens.inventory);
    this.progression = ctx.services.get(Tokens.progression);
    this.player = ctx.services.get(Tokens.player);
    this.time = ctx.services.get(Tokens.time);
    this.needs = ctx.services.get(Tokens.needs);
    this.crafting = ctx.services.get(Tokens.crafting);
    this.ui = ctx.services.get(Tokens.ui);
    this.weather = ctx.services.tryGet(Tokens.weather);
    this.rainedUntil = this.time.totalHours;
    // Platforms first so walls/roofs find their grid cells.
    const order = (r: PieceRecord) => (this.ctx.content.buildables.get(r.def).placement === 'platform' ? 0 : 1);
    [...this.pending].sort((a, b) => order(a) - order(b)).forEach((r) => this.spawn(r));
    this.pending = [];
    ctx.services.get(Tokens.interaction).addProvider({ candidates: (o, r) => this.candidates(o, r) });
  }

  save(): BuildingSave {
    return { nextUid: this.nextUid, pieces: [...this.pieces.values()].map((p) => p.record) };
  }

  // ---------------------------------------------------------------- service

  select(id: string | null): void {
    if (id && !this.ctx.content.buildables.has(id)) return;
    this.selected = id;
    this.clearGhost();
    this.status = null;
    if (id) this.userRot = this.player ? this.player.yaw : 0;
  }

  stationsNear(pos: THREE.Vector3, radius: number): Set<string> {
    const out = new Set<string>();
    for (const p of this.pieces.values()) {
      if (!p.def.station || p.record.out) continue;
      if (Math.hypot(p.record.x - pos.x, p.record.z - pos.z) <= radius && Math.abs(p.record.y - pos.y) < 3) out.add(p.def.station);
    }
    return out;
  }

  roofs(): RoofSpot[] {
    const out: RoofSpot[] = [];
    for (const { def, record: r } of this.pieces.values()) {
      if ((r.wear ?? 0) >= 1) continue; // blown apart
      if (def.placement === 'roof') out.push({ x: r.x, y: r.y + 0.6, z: r.z, half: this.pieceCfg.cellSize / 2 + 0.3 });
      else if (def.id === 'lean_to') out.push({ x: r.x, y: r.y + 1.5, z: r.z, half: 1.4 });
    }
    return out;
  }

  distanceToStation(station: string, pos: THREE.Vector3): number {
    let nearest = Infinity;
    for (const { def, record } of this.pieces.values()) {
      if (def.station === station && !record.out) nearest = Math.min(nearest, Math.hypot(record.x - pos.x, record.y - pos.y, record.z - pos.z));
    }
    return nearest;
  }

  // ---------------------------------------------------------------- pieces

  private spawn(record: PieceRecord): LivePiece {
    const def = this.ctx.content.buildables.get(record.def);
    const build = this.buildObject(record);
    const owner = `piece:${record.uid}`;
    const colliders = build.colliders.map((s) => this.world.physics.add(s, owner));
    const live: LivePiece = { record, def, object: build.object, colliders, fire: build.fire, water: build.water, soaked: 0 };
    this.showWater(live);

    switch (def.placement) {
      case 'platform':
        this.grid.addPlatform(record.cell![0], record.cell![1], { uid: record.uid, top: record.y });
        live.unclear = this.world.clearGround(record.x, record.z, 1.7, true);
        break;
      case 'edge':
        this.grid.addEdge(record.edge!, { uid: record.uid, kind: 'wall' });
        break;
      case 'ramp':
        this.grid.addEdge(record.edge!, { uid: record.uid, kind: 'ramp', outward: record.outward });
        live.unclear = this.world.clearGround(record.x, record.z, 1.2, true);
        break;
      case 'roof':
        this.grid.addRoof(record.cell![0], record.cell![1], record.uid);
        break;
      case 'free':
        live.unclear = this.world.clearGround(record.x, record.z, def.id === 'lean_to' ? 2 : 0.85);
        break;
    }

    if (def.placement === 'platform') live.unshade = this.world.addShade(record.x, record.z, 1.9, 0.6);
    else if (def.id === 'lean_to') live.unshade = this.world.addShade(record.x, record.z, 2.2, 0.55);

    if (build.fire) {
      const pos = new THREE.Vector3(record.x, record.y + 0.6, record.z);
      live.light = { position: pos, color: new THREE.Color('#ff9a4a'), intensity: 0, distance: 14 };
      live.unlight = this.world.lights.add(live.light);
    }
    this.pieces.set(record.uid, live);
    return live;
  }

  /** Builds a piece's model the way it looks now, and adds it to the scene. */
  private buildObject(record: PieceRecord): PieceBuild {
    const def = this.ctx.content.buildables.get(record.def);
    const build = buildPiece(def.model, { ...record, params: { ...record.params, worn: wornStage(record) } }, this.pieceCfg);
    this.ctx.scene.add(showInReflection(build.object));
    return build;
  }

  private removeObject(object: THREE.Object3D) {
    this.ctx.scene.remove(object);
    object.traverse((o) => {
      if (o instanceof THREE.Mesh && !o.geometry.userData.shared) o.geometry.dispose();
    });
  }

  private setWear(p: LivePiece, wear: number) {
    const before = wornStage(p.record);
    p.record.wear = wear;
    if (wornStage(p.record) === before) return;
    this.removeObject(p.object);
    p.object = this.buildObject(p.record).object;
  }

  private place(def: BuildableDef, pl: Placement) {
    if (!this.inventory.takeAll(def.cost)) return;
    const record: PieceRecord = {
      uid: this.nextUid++,
      def: def.id,
      x: pl.x,
      y: pl.y,
      z: pl.z,
      rot: pl.rot,
      params: pl.params,
      cell: pl.cell,
      edge: pl.edge,
      outward: pl.outward,
    };
    this.spawn(record);
    this.ctx.events.emit('building:placed', { buildable: def.id, uid: record.uid });
    this.ghostSignature = '';
  }

  /** Remove a piece (and anything resting on it), refunding part of the cost. */
  deconstruct(uid: number): void {
    const live = this.pieces.get(uid);
    if (!live) return;
    if (live.def.placement === 'platform' && live.record.cell) {
      for (const dep of this.grid.dependentsOfPlatform(live.record.cell[0], live.record.cell[1])) this.deconstruct(dep);
    }
    this.removeObject(live.object);
    live.colliders.forEach((id) => this.world.physics.remove(id));
    live.unlight?.();
    live.unclear?.();
    live.unshade?.();
    this.grid.removePiece(uid);
    this.pieces.delete(uid);
    const frac = this.ctx.config.building.refundFraction;
    for (const c of live.def.cost) {
      const n = Math.floor(c.count * frac);
      if (n > 0) this.inventory.give(c.item, n);
    }
    this.ctx.events.emit('building:removed', { buildable: live.def.id, uid });
  }

  // ---------------------------------------------------------------- interactions

  private candidates(origin: THREE.Vector3, radius: number): Interactable[] {
    const out: Interactable[] = [];
    for (const p of this.pieces.values()) {
      const r = p.record;
      const options = this.optionsFor(p);
      if (!options) continue;
      if (Math.hypot(r.x - origin.x, r.z - origin.z) > Math.max(radius, STATION_INTERACT_RADIUS) || Math.abs(r.y - origin.y) > (p.def.placement === 'roof' ? 3 : 2)) continue;
      out.push({
        key: `piece:${r.uid}`,
        title: this.titleOf(p),
        position: new THREE.Vector3(r.x, r.y + (p.def.id === 'lean_to' ? 1.2 : p.def.placement === 'roof' ? -1 : 0.3), r.z),
        options,
      });
    }
    return out;
  }

  private optionsFor(p: LivePiece): InteractionOption[] | undefined {
    if (p.def.id === 'campfire') return this.campfireOptions(p);
    if (p.def.id === 'lean_to') return this.leanToOptions(p);
    if (p.def.rainwater) return [this.drinkOption(p, p.def.rainwater.thirst)];
    return this.isWorn(p) ? [this.repairOption(p)] : undefined;
  }

  private titleOf({ def, record }: LivePiece): string {
    if (def.rainwater) return `${def.name} (${Math.floor(record.water ?? 0)}/${def.rainwater.capacity})`;
    const wear = record.wear ?? 0;
    if (wear >= 1) return `${def.name} (blown apart)`;
    return wear >= REPAIR_FROM ? `${def.name} (${Math.round(wear * 100)}% worn)` : def.name;
  }

  private isWorn(p: LivePiece): boolean {
    return !!p.def.repair && (p.record.wear ?? 0) >= REPAIR_FROM;
  }

  private repairOption(p: LivePiece): InteractionOption {
    const cost = repairCost(p.def.repair ?? [], p.record.wear ?? 0);
    const enough = this.inventory.hasAll(cost);
    return {
      label: 'Repair',
      cost,
      available: enough,
      reason: enough ? undefined : 'not enough materials',
      duration: 3,
      anim: 'gather',
      perform: () => {
        if (!this.inventory.takeAll(cost)) return;
        this.setWear(p, 0);
        this.ctx.events.emit('building:action', { buildable: p.def.id, action: 'repair', uid: p.record.uid });
      },
    };
  }

  private drinkOption(p: LivePiece, thirst: number): InteractionOption {
    const enough = (p.record.water ?? 0) >= 1;
    return {
      label: 'Drink',
      available: enough,
      reason: this.isCovered(p.record) ? 'empty, it needs open sky' : 'empty, it fills when it rains',
      duration: 1.5,
      anim: 'drink',
      perform: () => {
        if ((p.record.water ?? 0) < 1) return;
        p.record.water = p.record.water! - 1;
        this.showWater(p);
        this.needs.apply({ thirst });
        this.ctx.events.emit('building:action', { buildable: p.def.id, action: 'drink', uid: p.record.uid });
      },
    };
  }

  private showWater(p: LivePiece) {
    if (!p.water || !p.def.rainwater) return;
    const full = (p.record.water ?? 0) / p.def.rainwater.capacity;
    p.water.surface.visible = full > 0.02;
    p.water.surface.position.y = p.water.bottom + (p.water.top - p.water.bottom) * full;
  }

  private relightOption(p: LivePiece): InteractionOption {
    const cost = p.def.relight ?? [];
    const raining = this.weather && this.weather.rain > 0.05 && !this.isCovered(p.record);
    const reason = raining ? 'too wet, wait for the rain to stop' : this.inventory.hasAll(cost) ? undefined : 'not enough materials';
    return {
      label: 'Light',
      cost,
      available: !reason,
      reason,
      duration: 2.5,
      anim: 'craft',
      perform: () => {
        if (!this.inventory.takeAll(cost)) return;
        p.record.out = undefined;
        p.soaked = 0;
        this.ctx.events.emit('building:action', { buildable: p.def.id, action: 'light', uid: p.record.uid });
      },
    };
  }

  private campfireOptions(p: LivePiece): InteractionOption[] {
    if (p.record.out) return [this.relightOption(p)];
    const check = this.crafting.check('cook_fish');
    return [
      {
        label: 'Cook fish',
        available: check.ok,
        reason: check.missing.length ? 'you need raw fish' : check.noRoom ? 'your bag is full' : undefined,
        duration: 0,
        perform: () => {
          this.crafting.craft('cook_fish');
          this.ctx.events.emit('building:action', { buildable: 'campfire', action: 'cook', uid: p.record.uid });
        },
      },
    ];
  }

  private leanToOptions(p: LivePiece): InteractionOption[] {
    const { sleepFromHour, wakeHour } = this.ctx.config.time;
    const h = this.time.hours;
    const sleep: InteractionOption = {
      label: 'Sleep',
      available: h >= sleepFromHour || h < wakeHour - 1,
      reason: `you can sleep after ${sleepFromHour}:00`,
      duration: 0,
      perform: () => this.sleep(p),
    };
    const makeHome: InteractionOption = {
      label: 'Make this home',
      available: true,
      duration: 0,
      perform: () => {
        this.player.setRespawn(p.record.x, p.record.z);
        this.ui.toast('This lean-to is now your home. You will wake up here.', 'good');
      },
    };
    return [sleep, this.isWorn(p) ? this.repairOption(p) : makeHome];
  }

  private sleep(p: LivePiece) {
    const { config } = this.ctx;
    this.player.busy = true;
    this.player.setAnim('sleep');
    void this.ui
      .fadeThrough(() => {
        this.time.advanceTo(config.time.wakeHour);
        this.needs.apply({ hunger: -config.needs.sleepCost.hunger, thirst: -config.needs.sleepCost.thirst, stamina: 100, health: 15 });
        this.player.setRespawn(p.record.x, p.record.z);
        this.ctx.events.emit('player:slept', { day: this.time.day });
        this.ctx.events.emit('building:action', { buildable: 'lean_to', action: 'sleep', uid: p.record.uid });
      }, 1600)
      .then(() => {
        this.player.busy = false;
        this.player.setAnim('idle');
        this.ui.toast(`Day ${this.time.day}. You wake up rested.`, 'good');
        this.ctx.services.get(Tokens.game).saveNow();
      });
  }

  // ---------------------------------------------------------------- build mode

  private clearGhost() {
    if (this.ghost) {
      this.ctx.scene.remove(this.ghost);
      this.ghost.traverse((o) => {
        if (o instanceof THREE.Mesh && !o.geometry.userData.shared) o.geometry.dispose();
      });
    }
    this.ghost = null;
    this.ghostSignature = '';
  }

  private showGhost(def: BuildableDef, pl: Placement, valid: boolean) {
    const sig = `${def.id}|${pl.signature}|${valid}`;
    if (sig !== this.ghostSignature) {
      this.clearGhost();
      const build = buildPiece(def.model, { x: 0, y: 0, z: 0, rot: 0, params: this.relativeParams(pl) }, this.pieceCfg);
      const mat = valid ? ghostMaterials.valid : ghostMaterials.invalid;
      build.object.traverse((o) => {
        // Flames and the like aren't part of the preview.
        if (o.userData.effect) o.visible = false;
        else if (o instanceof THREE.Mesh) {
          o.material = mat;
          o.castShadow = false;
          o.receiveShadow = false;
        }
      });
      this.ghost = drawAsOverlay(build.object);
      this.ghost.renderOrder = 5;
      this.ctx.scene.add(this.ghost);
      this.ghostSignature = sig;
    }
    this.ghost!.position.set(pl.x, pl.y, pl.z);
    this.ghost!.rotation.y = pl.rot;
  }

  /** Piece params are in world heights; the ghost is built at the origin. */
  private relativeParams(pl: Placement): PieceParams {
    if (pl.params.legs) return { ...pl.params, legs: pl.params.legs.map((l) => l - pl.y) };
    return pl.params;
  }

  private aim(): { origin: THREE.Vector3; dir: THREE.Vector3 } {
    const { input, camera } = this.ctx;
    const ndc = input.pointer.insideCanvas ? new THREE.Vector2(input.pointer.x, input.pointer.y) : new THREE.Vector2(0, 0);
    this.raycaster.setFromCamera(ndc, camera);
    return { origin: this.raycaster.ray.origin.clone(), dir: this.raycaster.ray.direction.clone() };
  }

  update(dt: number): void {
    this.t += dt;
    this.applyWeather();
    this.animateFires();

    const { input } = this.ctx;
    if (!this.selected) return;
    const def = this.ctx.content.buildables.get(this.selected);

    if (input.wasPressed('cancel')) {
      input.consume('cancel');
      this.select(null);
      return;
    }
    if (input.wasPressed('rotate')) this.userRot += Math.PI / 4;

    const { origin, dir } = this.aim();
    const hit = this.world.physics.raycast(origin, dir, 70);

    if (input.wasPressed('deconstruct')) {
      const owner = hit?.collider?.owner;
      if (owner?.startsWith('piece:')) {
        const live = this.pieces.get(Number(owner.slice(6)));
        if (live) {
          this.deconstruct(live.record.uid);
          this.ui.toast(`Removed ${live.def.name} (half the materials returned).`, 'info');
        }
      } else this.ui.toast('Point at a building piece to remove it.', 'info');
    }

    if (!hit || hit.distance > 40) {
      this.clearGhost();
      this.status = { name: def.name, valid: false, reason: 'Point at the ground' };
      return;
    }

    const pl = getPlacementStrategy(def.placement)({
      def,
      hit,
      dir,
      grid: this.grid,
      world: this.world,
      config: this.ctx.config,
      userRot: this.userRot,
      player: this.player.position,
    });
    if (Math.hypot(pl.x - this.player.position.x, pl.z - this.player.position.z) > 14) {
      pl.valid = false;
      pl.reason = 'Too far away';
    }
    const unlocked = this.progression.isUnlocked(def.requires);
    const affordable = this.inventory.hasAll(def.cost);
    const reason = !unlocked ? 'Not unlocked yet' : pl.valid && !affordable ? 'Missing materials' : pl.reason;
    const ok = pl.valid && unlocked && affordable;
    this.status = { name: def.name, valid: ok, reason };
    this.showGhost(def, pl, ok);

    if (input.clicked) {
      if (ok) this.place(def, pl);
      else if (reason) this.ui.toast(reason, 'warn');
    }
  }

  /** Under a roof or lean-to, where the rain doesn't reach. */
  private isCovered(r: PieceRecord): boolean {
    return this.roofs().some((s) => Math.max(Math.abs(s.x - r.x), Math.abs(s.z - r.z)) < s.half && r.y < s.y);
  }

  /** Counts all rain and storms since last time, so the weather also does its work while you sleep. */
  private applyWeather() {
    const now = this.time.totalHours;
    const from = this.rainedUntil;
    this.rainedUntil = now;
    if (!this.weather || now <= from) return;
    const { weather } = this;
    let out = 0;
    let worst = 0; // most worn stage any thatch has just reached
    for (const p of this.pieces.values()) {
      if (p.def.repair) {
        const before = wornStage(p.record);
        this.setWear(p, wearThatch(p.record.wear ?? 0, from, now, (h) => weather.stormAt(h)));
        worst = Math.max(worst, wornStage(p.record) > before ? wornStage(p.record) : 0);
      }
      const basin = p.def.rainwater;
      if (!(p.fire && !p.record.out) && !basin) continue;
      if (this.isCovered(p.record)) continue;
      const rainAt = (h: number) => weather.rainAt(h);
      if (basin) {
        const water = collectRain(p.record.water ?? 0, from, now, rainAt, basin.perHour, basin.capacity);
        if (water !== p.record.water) {
          p.record.water = water;
          this.showWater(p);
        }
        continue;
      }
      p.soaked = soakFire(p.soaked, from, now, rainAt);
      if (p.soaked < 1) continue;
      p.record.out = true;
      out++;
      this.ctx.events.emit('building:fireOut', { uid: p.record.uid });
    }
    if (out) this.ui.toast(out > 1 ? 'The rain put out your campfires.' : 'The rain put out your campfire.', 'warn');
    if (worst === WORN_OUT) this.ui.toast('A storm has blown your thatch apart. It no longer keeps the rain out.', 'warn');
    else if (worst) this.ui.toast('The storm is tearing at your thatch. Palm fronds will fix it.', 'warn');
  }

  private animateFires() {
    const night = 1 - this.time.daylight;
    for (const p of this.pieces.values()) {
      if (!p.fire || !p.light) continue;
      p.fire.visible = !p.record.out;
      if (p.record.out) {
        p.light.intensity = 0;
        continue;
      }
      // It dies down as it gets wet.
      const strength = 1 - 0.75 * p.soaked;
      const k = p.record.uid * 1.7;
      const flicker = 0.85 + Math.sin(this.t * 13 + k) * 0.08 + Math.sin(this.t * 7.3 + k) * 0.07;
      p.fire.scale.set(1, strength * flicker * (0.95 + Math.sin(this.t * 17 + k) * 0.08), 1);
      p.light.intensity = (2 + 10 * night) * flicker * strength;
    }
  }
}
