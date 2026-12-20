import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphicsSettings, QUALITY, suggestLevel } from '../src/core/graphics';
import { ResolutionGovernor } from '../src/core/ResolutionGovernor';
import { distribution, percentile } from '../src/modules/benchmark/stats';
import { grassCoverData } from '../src/world/GrassField';

describe('Graphics settings', () => {
  afterEach(() => vi.unstubAllGlobals());

  const fakeStorage = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
  };

  it('starts at medium and ignores unknown levels', () => {
    fakeStorage();
    expect(new GraphicsSettings().level).toBe('medium');
    expect(new GraphicsSettings('potato').level).toBe('medium');
    // Names every object has must not count as levels.
    expect(new GraphicsSettings('toString').level).toBe('medium');
  });

  it('works without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    const g = new GraphicsSettings();
    g.set('low');
    expect(g.level).toBe('low');
  });

  it('remembers the choice, but not a URL override', () => {
    fakeStorage();
    expect(new GraphicsSettings('high').level).toBe('high');
    expect(new GraphicsSettings().level).toBe('medium');
    new GraphicsSettings().set('low');
    expect(new GraphicsSettings().level).toBe('low');
  });

  it('starts higher on a dedicated graphics card', () => {
    expect(suggestLevel('NVIDIA GeForce RTX 5060 Laptop GPU/PCIe/SSE2')).toBe('high');
    expect(suggestLevel('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe('high');
    expect(suggestLevel('AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17)')).toBe('high');
    expect(suggestLevel('AMD Radeon 860M Graphics (radeonsi, krackan1, ACO)')).toBe('medium');
    expect(suggestLevel('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics, OpenGL 4.6)')).toBe('medium');
    expect(suggestLevel('llvmpipe (LLVM 17.0.6, 256 bits)')).toBe('medium');
  });

  it('only suggests a level until the player picks one, and never stores it', () => {
    fakeStorage();
    const g = new GraphicsSettings();
    g.suggest('high');
    expect(g.level).toBe('high');
    expect(new GraphicsSettings().level).toBe('medium');
    // Picking the level that is already on counts as a choice too.
    g.set('high');
    expect(new GraphicsSettings().level).toBe('high');
    const picked = new GraphicsSettings('low');
    picked.suggest('high');
    expect(picked.level).toBe('low');
  });

  it('applies the settings now and on every change until stopped', () => {
    fakeStorage();
    const g = new GraphicsSettings();
    const seen: number[] = [];
    const stop = g.apply((q) => seen.push(q.grassDensity));
    g.set('high');
    g.set('high');
    stop();
    g.set('low');
    expect(seen).toEqual([QUALITY.medium.grassDensity, QUALITY.high.grassDensity]);
  });
});

describe('Benchmark statistics', () => {
  it('takes nearest-rank percentiles of unsorted samples', () => {
    const values = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(distribution(values)).toEqual({ p50: 50, p95: 95, p99: 99 });
    expect(percentile([7], 0.99)).toBe(7);
    expect(distribution([])).toEqual({ p50: 0, p95: 0, p99: 0 });
  });
});

describe('Grass cover', () => {
  it('grows on grassland, thinner in the jungle, and not on sand, rock or pond banks', () => {
    const colors = new Float32Array(5 * 3).fill(0.5);
    // sand, rock, soil (jungle), grass, grass on the pond's bank
    const layers = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1];
    const cover = grassCoverData(colors, layers, [0, 0, 0, 0, 1]);
    const at = (i: number) => cover[i * 4 + 3];
    expect([at(0), at(1), at(4)]).toEqual([0, 0, 0]);
    expect(at(3)).toBe(1);
    expect(at(2)).toBeGreaterThan(0);
    expect(at(2)).toBeLessThan(1);
    expect(cover[0]).toBe(0.5);
  });
});

describe('Automatic resolution', () => {
  /** Plays for `seconds` on a machine whose frame time depends on the resolution. */
  const play = (g: ResolutionGovernor, seconds: number, frameMs: (scale: number) => number) => {
    let changes = 0;
    for (let t = 0; t < seconds * 1000; ) {
      const ms = frameMs(g.scale);
      t += ms;
      if (g.frame(ms)) changes++;
    }
    return changes;
  };

  it('leaves a fast machine alone', () => {
    const g = new ResolutionGovernor();
    expect(play(g, 60, () => 16.7)).toBe(0);
    expect(g.scale).toBe(1);
  });

  it('drops until the game is smooth, then settles', () => {
    const g = new ResolutionGovernor();
    // 22 ms at full resolution, 8 of them fixed.
    const gpu = (s: number) => Math.max(16.7, 8 + 14 * s * s);
    play(g, 10, gpu);
    expect(gpu(g.scale)).toBeLessThan(18.5);
    // It retries the higher resolution now and then, but ever more rarely.
    expect(play(g, 300, gpu)).toBeLessThan(14);
  });

  it('keeps full resolution when pixels are not the problem', () => {
    const g = new ResolutionGovernor();
    play(g, 20, () => 33.3);
    expect(g.scale).toBe(1);
  });

  it('recovers when the scene gets lighter, and ignores long pauses', () => {
    const g = new ResolutionGovernor();
    play(g, 10, (s) => 8 + 20 * s * s);
    expect(g.scale).toBeLessThan(1);
    play(g, 60, () => 16.7);
    expect(g.scale).toBe(1);
    expect(g.frame(5000)).toBe(false);
  });
});

describe('Sky light', () => {
  it('is redone only after the sun has moved, with drawing and blurring on separate frames', async () => {
    const THREE = await import('three');
    const { DayNightRig } = await import('../src/world/Sky');
    const scene = new THREE.Scene();
    const rig = new DayNightRig(scene);
    const calls: string[] = [];
    const rigAny = rig as unknown as { skyCamera: { update: () => void }; blur: () => void; skyLight: unknown };
    rigAny.skyCamera.update = () => calls.push('draw');
    rigAny.blur = function (this: { skyLight: unknown }) {
      calls.push('blur');
      this.skyLight = {};
    };
    const renderer = {} as never;
    const frame = (hours: number) => {
      rig.update(hours, new THREE.Vector3());
      rig.updateLight(renderer, scene);
    };
    frame(9); // first: both at once
    expect(calls).toEqual(['draw', 'blur']);
    frame(9.001);
    expect(calls.length).toBe(2);
    // The sun moves about 0.24° per game minute: half an hour later is plenty.
    frame(9.5);
    expect(calls).toEqual(['draw', 'blur', 'draw']);
    frame(9.5);
    expect(calls).toEqual(['draw', 'blur', 'draw', 'blur']);
    frame(9.5);
    expect(calls.length).toBe(4);
  });
});
