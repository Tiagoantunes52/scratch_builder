import { describe, expect, it } from 'vitest';
import { CHARACTER } from '../scripts/build-character.mjs';
import { NODES } from '../src/content/nodes';
import { ACTIONS } from '../src/modules/player/CharacterRig';
import { CLOTH_COLORS, DEFAULT_LOOK, hairMesh, hairStylesFor, sanitizeLook, withBody } from '../src/modules/player/look';

describe('Character look', () => {
  it('falls back to defaults for missing or broken saves', () => {
    expect(sanitizeLook(undefined)).toEqual(DEFAULT_LOOK);
    expect(sanitizeLook({ body: 'robot', skin: 99, shirt: -1, shorts: 1.5, hair: '../x', beard: 'yes' })).toEqual(DEFAULT_LOOK);
  });

  it('keeps a valid look as it is', () => {
    const look = { body: 'female' as const, skin: 4, hair: 'buns', beard: false, hairColor: 5, shirt: CLOTH_COLORS.length - 1, shorts: 0 };
    expect(sanitizeLook(look)).toEqual(look);
  });

  it('only offers hair styles a body has, and no beard on the female body', () => {
    expect(hairStylesFor('female').map((s) => s.id)).not.toContain('short');
    expect(sanitizeLook({ ...DEFAULT_LOOK, body: 'female', hair: 'short', beard: true })).toMatchObject({ hair: 'long', beard: false });
    expect(withBody({ ...DEFAULT_LOOK, hair: 'buzzed', beard: true }, 'female')).toMatchObject({ body: 'female', hair: 'buzzed', beard: false });
    expect(hairMesh({ ...DEFAULT_LOOK, body: 'female', hair: 'buzzed' })).toBe('Hair_BuzzedFemale');
    expect(hairMesh({ ...DEFAULT_LOOK, hair: 'none' })).toBeNull();
  });

  it('uses hair meshes the asset build makes', () => {
    for (const body of ['male', 'female'] as const) {
      for (const style of hairStylesFor(body)) {
        const mesh = style.mesh[body];
        if (mesh) expect(Object.keys(CHARACTER.hair.styles)).toContain(mesh);
      }
    }
  });
});

describe('Character animations', () => {
  it('has a clip for every activity in the content', () => {
    for (const node of NODES) {
      for (const action of node.actions) {
        if (action.anim) expect(ACTIONS[action.anim], `${node.id}.${action.id}`).toBeDefined();
      }
    }
    for (const anim of ['craft', 'eat', 'sleep'] as const) expect(ACTIONS[anim]).toBeDefined();
  });

  it('only uses clips the asset build exports, within their length', () => {
    const exported: string[] = CHARACTER.anims.clips;
    for (const spec of Object.values(ACTIONS)) {
      expect(exported).toContain(spec!.clip);
      if (spec!.segment) expect(spec!.segment[0]).toBeLessThanOrEqual(spec!.segment[1]);
    }
    for (const clip of ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land', 'Swim_Idle_Loop', 'Swim_Fwd_Loop', 'Idle_FoldArms_Loop']) {
      expect(exported).toContain(clip);
    }
  });
});
