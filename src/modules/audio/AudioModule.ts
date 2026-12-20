import * as THREE from 'three';
import type { MediaManifest } from '../../assets/AssetLibrary';
import type { GameContext, GameModule } from '../../core/Module';
import { Tokens, type AudioService, type BuildingService, type PlayerService, type TimeService, type WeatherService, type WorldService } from '../../services';
import { soundMix, strideLength, type Mix } from './mix';

const STORAGE_KEY = 'scratch_builder.volume.v1';
const DEFAULT_VOLUME = 0.7;
/** How often the surroundings are looked at, in seconds. */
const LISTEN_EVERY = 0.25;
/** Seconds a change in the surroundings takes to be heard. */
const FADE = 0.6;

const random = (min: number, max: number) => min + Math.random() * (max - min);

/**
 * Plays recorded sounds (scripts/build-media.mjs) for the place, the time of
 * day and what the player does. Silent when the files are missing.
 */
export class AudioModule implements GameModule, AudioService {
  readonly id = 'audio';
  /** Keeps the pause menu quiet rather than frozen. */
  readonly runWhilePaused = true;

  private ctx!: GameContext;
  private world!: WorldService;
  private time!: TimeService;
  private player!: PlayerService;
  private building?: BuildingService;
  private weather?: WeatherService;

  private audio: AudioContext | null = null;
  private master!: GainNode;
  private surf!: GainNode;
  private surfPan!: StereoPannerNode;
  private loops = new Map<keyof Mix, GainNode>();
  private buffers = new Map<string, AudioBuffer[]>();
  private level = readVolume();
  private cleanup: Array<() => void> = [];

  private sinceListen = Infinity;
  private nextWave = 0;
  private nextGull = 6;
  private clock = 0;
  private walked = 0;
  private lastSplash = 0;
  private readonly lastPosition = new THREE.Vector3();
  private readonly seaward = new THREE.Vector2();

  get volume(): number {
    return this.level;
  }

  setVolume(volume: number): void {
    this.level = Math.min(1, Math.max(0, volume));
    try {
      localStorage.setItem(STORAGE_KEY, String(this.level));
    } catch {
      // Private browsing: it just lasts for this session.
    }
    this.applyVolume();
  }

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.time = ctx.services.get(Tokens.time);
    this.world = ctx.services.get(Tokens.world);
    ctx.services.provide(Tokens.audio, this);
  }

  start(ctx: GameContext): void {
    this.player = ctx.services.get(Tokens.player);
    this.building = ctx.services.tryGet(Tokens.building);
    this.weather = ctx.services.tryGet(Tokens.weather);
    this.lastPosition.copy(this.player.position);
    const assets = ctx.services.get(Tokens.assets);
    if (!assets.media || typeof AudioContext === 'undefined') return;

    const audio = new AudioContext();
    this.audio = audio;
    const limiter = new DynamicsCompressorNode(audio, { threshold: -10, ratio: 8 });
    this.master = new GainNode(audio, { gain: 0 });
    this.master.connect(limiter).connect(audio.destination);
    this.surfPan = new StereoPannerNode(audio);
    this.surf = new GainNode(audio, { gain: 0 });
    this.surf.connect(this.surfPan).connect(this.master);
    this.applyVolume();

    // Browsers only allow sound after the player has clicked or pressed a key.
    const wake = () => {
      if (audio.state === 'suspended' && document.visibilityState === 'visible') void audio.resume();
    };
    const onVisibility = () => (document.visibilityState === 'hidden' ? void audio.suspend() : wake());
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(
      () => window.removeEventListener('pointerdown', wake),
      () => window.removeEventListener('keydown', wake),
      () => document.removeEventListener('visibilitychange', onVisibility),
      ctx.events.on('node:action', ({ action }) => {
        if (action === 'chop') this.play('treeFall', 0.9);
        else if (action === 'knap') this.play('stepStone', 1.2, 0, 0.7);
      }),
    );
    // Far thunder is quieter and deeper.
    this.cleanup.push(ctx.events.on('weather:thunder', ({ distance }) => this.play('thunder', 1.3 / (1 + distance / 1100), random(-0.6, 0.6), 1.1 - Math.min(0.35, distance / 8000))));
    // Sounds arrive while the game already runs; each joins in when it's ready.
    for (const [name, sound] of Object.entries(assets.media.sounds)) void this.fetchSound(name, sound, (url) => assets.url(url));
  }

  private async fetchSound(name: string, sound: MediaManifest['sounds'][string], resolve: (url: string) => string): Promise<void> {
    const audio = this.audio!;
    try {
      const buffers = await Promise.all(
        sound.urls.map(async (url) => {
          const res = await fetch(resolve(url));
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return audio.decodeAudioData(await res.arrayBuffer());
        }),
      );
      if (this.audio !== audio) return; // the game was closed meanwhile
      this.buffers.set(name, buffers);
      if (!sound.loop) return;
      const gain = new GainNode(audio, { gain: 0 });
      const source = new AudioBufferSourceNode(audio, { buffer: buffers[0], loop: true, loopStart: sound.loop.start, loopEnd: sound.loop.end });
      source.connect(gain).connect(this.master);
      source.start(0, random(sound.loop.start, sound.loop.end));
      this.loops.set(name as keyof Mix, gain);
      this.sinceListen = Infinity;
    } catch (err) {
      console.warn(`[audio] could not load "${name}"`, err);
    }
  }

  private applyVolume(): void {
    if (!this.audio) return;
    // Squared, because loudness isn't perceived linearly.
    const duck = this.ctx.state.paused ? 0.35 : 1;
    this.master.gain.setTargetAtTime(this.level ** 2 * 1.6 * duck, this.audio.currentTime, 0.1);
  }

  /** Play one variation of a sound once. */
  private play(name: string, gain: number, pan = 0, rate = 1, out: AudioNode = this.master): void {
    const list = this.buffers.get(name);
    if (!this.audio || this.audio.state !== 'running' || !list) return;
    const source = new AudioBufferSourceNode(this.audio, { buffer: list[Math.floor(Math.random() * list.length)], playbackRate: rate * random(0.93, 1.07) });
    const level = new GainNode(this.audio, { gain: gain * random(0.8, 1.1) });
    source.connect(level).connect(new StereoPannerNode(this.audio, { pan })).connect(out);
    source.start();
  }

  update(dt: number): void {
    if (!this.audio) return;
    const { paused } = this.ctx.state;
    this.clock += dt;
    this.sinceListen += dt;
    if (this.sinceListen > LISTEN_EVERY) {
      this.sinceListen = 0;
      this.applyVolume();
      this.listen();
    }
    // Single recorded waves, overlapping at random, never sound like a loop.
    if (this.clock > this.nextWave) {
      this.play('wave', random(0.6, 1.1), random(-0.5, 0.5), random(0.62, 0.95), this.surf);
      this.nextWave = this.clock + random(0.7, 2.2);
    }
    if (!paused) this.footsteps(dt);
  }

  private listen(): void {
    const { x, y, z } = this.player.position;
    const sea = this.distanceToSea(x, z);
    const mix = soundMix({
      sea,
      altitude: y - this.world.waterLevel(),
      biome: this.world.heightfield.biomeAt(x, z),
      daylight: this.time.daylight,
      hours: this.time.hours,
      fire: this.building?.distanceToStation('campfire', this.player.position) ?? Infinity,
      rain: this.weather?.rain ?? 0,
      storm: this.weather?.storm ?? 0,
    });
    const now = this.audio!.currentTime;
    this.surf.gain.setTargetAtTime(mix.surf, now, FADE);
    this.loops.forEach((gain, name) => gain.gain.setTargetAtTime(mix[name], now, FADE));
    // The sea is heard from where it is, relative to the view.
    const right = new THREE.Vector3().setFromMatrixColumn(this.ctx.camera.matrixWorld, 0);
    const side = sea < 2 ? 0 : this.seaward.x * right.x + this.seaward.y * right.z;
    this.surfPan.pan.setTargetAtTime(side * 0.6, now, FADE);

    if (this.clock > this.nextGull) {
      this.nextGull = this.clock + random(7, 26);
      if (this.time.daylight > 0.4 && sea < 60 && (this.weather?.rain ?? 0) < 0.3) this.play('gull', random(0.12, 0.4) * (1 - sea / 80), random(-0.8, 0.8));
    }
  }

  /** Looks for water around the player; also sets `seaward`, its average direction. */
  private distanceToSea(x: number, z: number): number {
    const level = this.world.waterLevel();
    const hf = this.world.heightfield;
    this.seaward.set(0, 0);
    if (hf.heightAt(x, z) < level) return 0;
    for (const r of [2, 5, 10, 17, 27, 40, 58, 80, 110]) {
      let found = false;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        if (hf.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r) >= level) continue;
        found = true;
        this.seaward.x += Math.cos(a);
        this.seaward.y += Math.sin(a);
      }
      if (found) {
        this.seaward.normalize();
        return r;
      }
    }
    return 150;
  }

  private footsteps(dt: number): void {
    const p = this.player.position;
    const moved = Math.hypot(p.x - this.lastPosition.x, p.z - this.lastPosition.z);
    this.lastPosition.copy(p);
    if (dt <= 0 || moved > 3) return; // teleported
    const speed = moved / dt;
    if (speed < 0.4) {
      this.walked = 0.4; // so the first step comes soon
      return;
    }
    this.walked += moved;
    const depth = this.world.waterDepthAt(p.x, p.z);
    if (this.player.swimming || depth > 0.12) {
      if (this.clock - this.lastSplash < (this.player.swimming ? 1.1 : 0.5)) return;
      this.lastSplash = this.clock;
      this.play('splash', this.player.swimming ? 0.35 : 0.22, 0, this.player.swimming ? 0.85 : 1.25);
      return;
    }
    if (this.walked < strideLength(speed)) return;
    if (p.y - this.world.physics.groundHeight(p.x, p.z) > 0.2) return; // in the air
    this.walked = 0;
    const ground = this.world.heightfield.heightAt(p.x, p.z);
    const biome = this.world.heightfield.biomeAt(p.x, p.z);
    const name = p.y > ground + 0.35 ? 'stepWood' : biome === 'rock' ? 'stepStone' : 'stepSand';
    this.play(name, 0.3 + Math.min(0.35, speed * 0.05), random(-0.08, 0.08));
  }

  dispose(): void {
    this.cleanup.forEach((fn) => fn());
    void this.audio?.close();
    this.audio = null;
  }
}

function readVolume(): number {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const v = stored === null ? NaN : Number(stored);
    return v >= 0 && v <= 1 ? v : DEFAULT_VOLUME;
  } catch {
    return DEFAULT_VOLUME;
  }
}
