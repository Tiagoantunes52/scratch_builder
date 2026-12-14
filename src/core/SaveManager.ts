/** Bump when the save shape changes, and add a migration below. */
export const SAVE_VERSION = 1;

export interface SaveData {
  version: number;
  savedAt: number;
  seed: number;
  /** One slice per module, keyed by module id. */
  modules: Record<string, unknown>;
}

/** Upgrades a save from version N to N+1. */
export type Migration = (save: SaveData) => SaveData;

export interface SaveStorage {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
}

/** localStorage, but never throws (private mode, sandboxed iframes, quota). */
export class LocalSaveStorage implements SaveStorage {
  private fallback = new MemorySaveStorage();

  read(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return this.fallback.read(key);
    }
  }

  write(key: string, value: string): void {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      this.fallback.write(key, value);
    }
  }

  remove(key: string): void {
    try {
      window.localStorage.removeItem(key);
    } catch {
      this.fallback.remove(key);
    }
  }
}

export class MemorySaveStorage implements SaveStorage {
  private map = new Map<string, string>();
  read(key: string) {
    return this.map.get(key) ?? null;
  }
  write(key: string, value: string) {
    this.map.set(key, value);
  }
  remove(key: string) {
    this.map.delete(key);
  }
}

export interface Saveable {
  readonly id: string;
  save?(): unknown;
  load?(data: unknown): void;
}

export class SaveManager {
  constructor(
    private readonly storage: SaveStorage,
    private readonly key: string,
    /** migrations[n] upgrades version n → n+1. */
    private readonly migrations: Record<number, Migration> = {},
  ) {}

  collect(seed: number, modules: Saveable[]): SaveData {
    const data: SaveData = { version: SAVE_VERSION, savedAt: Date.now(), seed, modules: {} };
    for (const m of modules) {
      if (!m.save) continue;
      const slice = m.save();
      if (slice !== undefined) data.modules[m.id] = slice;
    }
    return data;
  }

  write(data: SaveData): void {
    this.storage.write(this.key, JSON.stringify(data));
  }

  /** Returns null for a missing, corrupt or too-new save. */
  read(): SaveData | null {
    const raw = this.storage.read(this.key);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as SaveData;
      if (typeof parsed !== 'object' || parsed === null || typeof parsed.version !== 'number') return null;
      return this.migrate(parsed);
    } catch (err) {
      console.warn('[save] could not read save', err);
      return null;
    }
  }

  migrate(save: SaveData): SaveData | null {
    let current = save;
    if (current.version > SAVE_VERSION) {
      console.warn(`[save] save version ${current.version} is newer than this game (${SAVE_VERSION})`);
      return null;
    }
    while (current.version < SAVE_VERSION) {
      const step = this.migrations[current.version];
      if (!step) {
        console.warn(`[save] no migration from version ${current.version}`);
        return null;
      }
      current = { ...step(current), version: current.version + 1 };
    }
    return current;
  }

  apply(data: SaveData, modules: Saveable[]): void {
    for (const m of modules) {
      if (!m.load) continue;
      try {
        m.load(data.modules[m.id]);
      } catch (err) {
        // One broken slice shouldn't block loading the rest of the game.
        console.error(`[save] module "${m.id}" failed to load its data`, err);
      }
    }
  }

  exists(): boolean {
    return this.read() !== null;
  }

  clear(): void {
    this.storage.remove(this.key);
  }
}
