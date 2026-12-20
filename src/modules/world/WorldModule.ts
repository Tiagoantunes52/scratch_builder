import { showInReflection } from '../../core/layers';
import { mirror } from '../../core/sceneTextures';
import * as THREE from 'three';
import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type PlayerService, type TimeService, type WeatherService, type WorldService } from '../../services';
import { GrassField, type ClearedSpot } from '../../world/GrassField';
import { CloudShadows, cloudCoverAt, ShadeMap } from '../../world/groundLight';
import type { HeightField } from '../../world/HeightField';
import { InstancedLayer, modelDetail } from '../../world/InstancedLayer';
import { generateIsland, type DecorKind, type DecorPlacement, type IslandData } from '../../world/IslandGenerator';
import { LightPool } from '../../world/LightPool';
import { sharedUniforms } from '../../world/materials';
import { skyUniforms } from '../../world/skyShader';
import { getModel, hasModel } from '../../world/models/registry';
import { PhysicsWorld } from '../../world/Physics';
import { DayNightRig } from '../../world/Sky';
import { buildTerrainMesh, type TerrainLayer, type TerrainTextures, type TerrainUniforms } from '../../world/TerrainMesh';
import { buildWater, createHeightTexture, type WaterUniforms } from '../../world/Water';
import { seaState, waveHeight } from '../../world/waves';

/** How each kind of ground decoration is drawn. */
const DECOR: Record<DecorKind, { sway: number; drawDistance: number; chunkSize?: number; shadow?: boolean; fallback?: string }> = {
  fern: { sway: 1.2, drawDistance: 90, chunkSize: 32 },
  flower: { sway: 1.5, drawDistance: 70 },
  shell: { sway: 0, drawDistance: 55 },
  pebble: { sway: 0, drawDistance: 60 },
  // Real plant scans when loaded; ferns stand in for them otherwise.
  anthurium: { sway: 0.6, drawDistance: 80, chunkSize: 32, fallback: 'fern' },
  // Around the pond (see placePondDecor); shrubs in the jungle too.
  reed: { sway: 1.6, drawDistance: 70, fallback: 'grass' },
  shrub: { sway: 0.5, drawDistance: 150, chunkSize: 32, shadow: true, fallback: 'bush' },
  // Patches of plants; bigger chunks, since there are so many of them.
  undergrowth: { sway: 0.8, drawDistance: 240, chunkSize: 40, fallback: 'fern' },
};

/** Whether clearing a spot removes this plant. Patches are wide, so they go a little sooner. */
const covers = (s: ClearedSpot, d: DecorPlacement) => Math.hypot(d.x - s.x, d.z - s.z) < s.radius + (d.kind === 'undergrowth' ? 1.1 : 0.3);

/** Generates the island and owns terrain, water, sky, lighting and physics. */
export class WorldModule implements GameModule, WorldService {
  readonly id = 'world';
  island!: IslandData;
  physics!: PhysicsWorld;
  lights!: LightPool;
  private ctx!: GameContext;
  private time!: TimeService;
  private player?: PlayerService;
  private weather?: WeatherService;
  private rig!: DayNightRig;
  private terrainUniforms!: TerrainUniforms;
  private ocean!: WaterUniforms;
  private pool!: WaterUniforms;
  private decor: Array<{ layer: InstancedLayer; items: DecorPlacement[] }> = [];
  /** Share of the undergrowth that is drawn (graphics quality). */
  private undergrowth = 1;
  private readonly cleared = new Set<ClearedSpot>();
  private coastRocks: InstancedLayer | null = null;
  private elapsed = 0;
  private grass!: GrassField;
  private readonly clouds = new CloudShadows();
  private readonly shade = new ShadeMap();
  private stopQuality?: () => void;

  get heightfield(): HeightField {
    return this.island.heightfield;
  }

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.time = ctx.services.get(Tokens.time);
    const { scene, config } = ctx;

    this.island = generateIsland(ctx.state.seed, ctx.content.nodes.all(), config.world);
    const hf = this.island.heightfield;
    this.physics = new PhysicsWorld(hf);

    const terrain = buildTerrainMesh(hf, this.terrainTextures(ctx), { pond: this.island.spring });
    this.terrainUniforms = terrain.uniforms;
    scene.add(showInReflection(terrain.mesh));

    const heightTex = createHeightTexture(hf);
    this.grass = new GrassField(hf, heightTex, terrain.mesh.geometry);
    scene.add(this.grass.group);
    const ocean = buildWater(hf, heightTex, {
      colors: { shallow: '#36dccb', mid: '#0aa6bd', deep: '#07467a' },
      mirror: true,
    });
    this.ocean = ocean.uniforms;
    // The wave grid follows the camera (snapped, so waves don't shimmer).
    ocean.mesh.onBeforeRender = (_r, _s, camera) => {
      this.ocean.uGridOrigin.value.set(Math.round(camera.position.x * 4) / 4, Math.round(camera.position.z * 4) / 4);
    };
    scene.add(ocean.mesh);

    const { spring } = this.island;
    const pool = buildWater(hf, heightTex, {
      colors: { shallow: '#5cc4bb', mid: '#2b97a3', deep: '#1d6f86' },
      foam: 0.35,
      turbidity: 0.7,
      waves: false,
      geometry: new THREE.CircleGeometry(spring.radius + 2.5, 32).rotateX(-Math.PI / 2),
    });
    this.pool = pool.uniforms;
    this.pool.uWaterLevel.value = spring.surfaceY;
    this.pool.uGridOrigin.value.set(spring.x, spring.z);
    scene.add(pool.mesh);
    this.addSpringRocks(scene);
    this.addCoastRocks(scene);

    this.addDecor(scene);
    this.rig = new DayNightRig(scene);
    this.stopQuality = ctx.graphics.apply((q) => {
      this.rig.setShadowQuality(q.shadowMapSize, q.shadowDistance);
      this.grass.setDensity(q.grassDensity);
      modelDetail.scale = q.modelDetail;
      this.undergrowth = q.undergrowth;
      for (const { layer, items } of this.decor) if (items[0]?.kind === 'undergrowth') items.forEach((d, i) => layer.setVisible(i, this.shows(d, i, items.length)));
    });
    this.lights = new LightPool(scene, 4);
    const assets = ctx.services.tryGet(Tokens.assets);
    if (assets?.media?.stars) new THREE.TextureLoader().load(assets.url(assets.media.stars), (map) => this.rig.useStars(map));
    const env = assets?.environment;
    if (env) {
      const pmrem = new THREE.PMREMGenerator(ctx.renderer);
      this.rig.useEnvironment(scene, pmrem.fromEquirectangular(env.texture).texture, env.sunAzimuth);
      pmrem.dispose();
    }

    ctx.services.provide(Tokens.world, this);
  }

  start(ctx: GameContext): void {
    this.player = ctx.services.tryGet(Tokens.player);
    this.weather = ctx.services.tryGet(Tokens.weather);
  }

  dispose(): void {
    this.stopQuality?.();
  }

  private addSpringRocks(scene: THREE.Scene) {
    const { spring } = this.island;
    const hf = this.island.heightfield;
    // A loose, uneven ring: reeds fill the gaps (see placePondDecor).
    const count = 10;
    // Decoration only (nothing to gather): the beach rock scan when loaded, else the placeholder stone.
    const meshes = getModel('pond_rock', 0, 'stone').lods[0].parts.map((p) => new THREE.InstancedMesh(p.geometry, p.material, count));
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.sin(i * 5.3) * 0.25;
      const r = spring.radius + 0.7 + Math.sin(i * 7.1) * 0.5;
      const x = spring.x + Math.cos(a) * r;
      const z = spring.z + Math.sin(a) * r;
      const s = 2.2 + Math.abs(Math.sin(i * 3.3)) * 1.4;
      m.compose(new THREE.Vector3(x, hf.heightAt(x, z) - 0.05, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, a * 3, 0)), new THREE.Vector3(s, s, s));
      for (const mesh of meshes) mesh.setMatrixAt(i, m);
    }
    for (const mesh of meshes) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
  }

  /** Photo layers for the terrain; any that didn't load are simply left out. */
  private terrainTextures(ctx: GameContext): TerrainTextures | null {
    const assets = ctx.services.tryGet(Tokens.assets);
    if (!assets) return null;
    // Higher anisotropy keeps scanned terrain detail crisp at grazing camera angles.
    // Respect the device limit; unlike increasing texture resolution, this adds no asset bytes.
    const aniso = Math.min(16, ctx.renderer.capabilities.getMaxAnisotropy());
    const layer = (name: string): TerrainLayer | undefined => {
      const map = assets.texture(`${name}_color`);
      const normal = assets.texture(`${name}_normal`);
      const average = assets.averageColor(`${name}_color`);
      if (!map || !normal || !average) return undefined;
      map.anisotropy = normal.anisotropy = aniso;
      return { map, normal, average };
    };
    const textures: TerrainTextures = {
      sand: layer('sand'),
      seabed: layer('seabed'),
      grass: layer('grass'),
      soil: layer('soil'),
      bank: layer('bank'),
      rock: layer('rock'),
    };
    return Object.values(textures).some(Boolean) ? textures : null;
  }

  /**
   * Rocky patches at the waterline (only when their scan is loaded: there's
   * no placeholder). Each one is solid: a collider built from its far,
   * simplified mesh, so you can climb onto them.
   */
  private addCoastRocks(scene: THREE.Scene) {
    const items = this.island.coastRocks;
    if (!items.length || !hasModel('coast_rocks')) return;
    const model = getModel('coast_rocks');
    const layer = new InstancedLayer(model, items, { castShadow: true, shadowLod: model.lods.length - 1, reflect: true, name: 'scenery:coast_rocks' });
    scene.add(layer.group);
    this.coastRocks = layer;
    const parts = model.lods[model.lods.length - 1].parts;
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    for (const it of items) {
      m.compose(new THREE.Vector3(it.x, it.y, it.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), it.rot), new THREE.Vector3(it.scale, it.scale, it.scale));
      const vertices: number[] = [];
      const indices: number[] = [];
      for (const part of parts) {
        const pos = part.geometry.attributes.position;
        const base = vertices.length / 3;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(m);
          vertices.push(v.x, v.y, v.z);
        }
        const index = part.geometry.index;
        const count = index ? index.count : pos.count;
        for (let i = 0; i < count; i++) indices.push(base + (index ? index.getX(i) : i));
      }
      this.physics.add({ kind: 'mesh', vertices: new Float32Array(vertices), indices: new Uint32Array(indices) }, 'scenery:coast_rocks');
    }
  }

  private addDecor(scene: THREE.Scene) {
    // Group placements by kind and variant; each group becomes one chunked layer.
    const groups = new Map<string, { kind: DecorKind; variant: number; list: DecorPlacement[] }>();
    for (const d of this.island.decor) {
      const key = `${d.kind}#${d.variant}`;
      if (!groups.has(key)) groups.set(key, { kind: d.kind, variant: d.variant, list: [] });
      groups.get(key)!.list.push(d);
    }
    for (const [key, g] of groups) {
      const cfg = DECOR[g.kind];
      const modelKey = hasModel(key) ? key : g.kind;
      const model = getModel(modelKey, cfg.sway, cfg.fallback);
      const items = g.list.map((d) => ({ x: d.x, y: d.y - 0.02, z: d.z, rot: d.rot, scale: d.scale, up: d.up }));
      const layer = new InstancedLayer(model, items, {
        drawDistance: cfg.drawDistance,
        chunkSize: cfg.chunkSize,
        castShadow: cfg.shadow,
        reflect: cfg.shadow,
        shadowLod: model.lods.length > 1 ? model.lods.length - 1 : undefined,
        name: `decor:${key}`,
      });
      scene.add(layer.group);
      this.decor.push({ layer, items: g.list });
    }
  }

  clearGround(x: number, z: number, radius: number, keepGrass = false): () => void {
    const spot = { x, z, radius, keepGrass };
    this.cleared.add(spot);
    this.updatePlants(spot);
    return () => {
      this.cleared.delete(spot);
      this.updatePlants(spot);
    };
  }

  addShade(x: number, z: number, radius: number, strength: number): () => void {
    return this.shade.add(x, z, radius, strength);
  }

  sunThroughClouds(x: number, z: number): number {
    return 1 - cloudCoverAt(x, z, this.elapsed, this.rig.lightDir, this.weather?.clouds ?? 0);
  }

  /** Show or hide the small plants in and around a spot that was cleared or released. */
  private updatePlants(changed: ClearedSpot) {
    for (const { layer, items } of this.decor) {
      items.forEach((d, i) => {
        if (covers(changed, d)) layer.setVisible(i, this.shows(d, i, items.length));
      });
    }
  }

  private shows(d: DecorPlacement, index: number, count: number): boolean {
    if (d.kind === 'undergrowth' && index >= count * this.undergrowth) return false;
    return ![...this.cleared].some((s) => covers(s, d));
  }

  waterLevel(): number {
    return this.time.tideLevel;
  }

  /** Height of the moving sea surface (tide + waves) at a point. */
  surfaceAt(x: number, z: number): number {
    const level = this.waterLevel();
    const hf = this.heightfield;
    return level + waveHeight(x, z, this.elapsed, (px, pz) => Math.max(0, level - hf.heightAt(px, pz)));
  }

  waterDepthAt(x: number, z: number): number {
    return Math.max(0, this.surfaceAt(x, z) - this.heightfield.heightAt(x, z));
  }

  update(dt: number): void {
    this.elapsed += dt;
    sharedUniforms.uTime.value = this.elapsed;
    const level = this.waterLevel();
    this.ocean.uWaterLevel.value = level;
    this.ocean.uWaveScale.value = seaState.scale;
    this.terrainUniforms.uWaterLevel.value = level;
    mirror.level = level;
    // From under the surface there's nothing to mirror.
    mirror.active = this.ctx.camera.position.y > level + 0.1;
    // Move the physics world forward (applies the player's last move).
    this.physics.step(dt);
  }

  lateUpdate(): void {
    const focus = this.player?.position ?? new THREE.Vector3();
    for (const { layer } of this.decor) layer.update(this.ctx.camera.position);
    this.coastRocks?.update(this.ctx.camera.position);
    this.grass.update(this.ctx.camera, this.cleared);
    this.rig.update(this.time.hours, this.ctx.camera.position, this.weather);
    this.terrainUniforms.uDaylight.value = this.rig.daylight;
    this.clouds.update(this.elapsed, this.rig.lightDir, this.weather?.clouds ?? 0);
    this.shade.update();
    const { x, z } = this.ctx.camera.position;
    skyUniforms.uSunClear.value = this.sunThroughClouds(x, z);
    for (const w of [this.ocean, this.pool]) w.uLightTint.value.copy(this.rig.lightTint);
    this.lights.update(focus);
  }
}
