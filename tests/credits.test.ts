import { describe, expect, it } from 'vitest';
import type { AssetManifest } from '../src/assets/AssetLibrary';

const [manifest] = Object.values(import.meta.glob<AssetManifest>('../public/assets/assets.json', { eager: true, import: 'default' }));

describe('Art credits', () => {
  const credits = manifest.credits!;

  it('name a source and a licence we may use for every asset', () => {
    expect(credits.length).toBeGreaterThan(10);
    for (const c of credits) {
      expect(c.source && c.usedFor, c.title).toBeTruthy();
      // The repository is public, so only licences that allow sharing the files themselves.
      expect(['CC0', 'CC BY'], c.title).toContain(c.licence);
      // Nothing left to look up.
      expect(Object.values(c).join(' '), c.title).not.toMatch(/to (check|fill in)/);
    }
  });

  it('give CC BY assets what that licence asks for: the author and the changes', () => {
    for (const c of credits.filter((c) => c.licence === 'CC BY')) expect(c.author && c.changes, c.title).toBeTruthy();
  });

  it('list each asset once', () => {
    expect(new Set(credits.map((c) => c.title)).size).toBe(credits.length);
  });
});
