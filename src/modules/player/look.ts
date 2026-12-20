/**
 * How the player character looks. Saved with the game and changed from the
 * Character panel (Menu → Character). Colours are picked from small palettes
 * so every combination fits the art.
 */
export type BodyType = 'male' | 'female';

export interface CharacterLook {
  body: BodyType;
  /** Index into SKIN_TONES. */
  skin: number;
  /** Hair style id (see HAIR_STYLES). */
  hair: string;
  /** Index into HAIR_COLORS. */
  hairColor: number;
  /** Indices into CLOTH_COLORS. */
  shirt: number;
  shorts: number;
}

/** Multipliers on the skin texture (linear RGB); the texture itself is a light tan. */
export const SKIN_TONES: Array<{ name: string; rgb: [number, number, number] }> = [
  { name: 'Fair', rgb: [1.1, 1.04, 1.0] },
  { name: 'Light', rgb: [1, 0.93, 0.86] },
  { name: 'Tan', rgb: [0.8, 0.66, 0.55] },
  { name: 'Brown', rgb: [0.52, 0.38, 0.29] },
  { name: 'Dark', rgb: [0.3, 0.2, 0.15] },
];

export const HAIR_COLORS: Array<{ name: string; hex: string }> = [
  { name: 'Black', hex: '#1c1612' },
  { name: 'Dark brown', hex: '#3b2618' },
  { name: 'Brown', hex: '#6b4426' },
  { name: 'Auburn', hex: '#8a3f22' },
  { name: 'Blond', hex: '#c9a467' },
  { name: 'Grey', hex: '#8d8a86' },
];

export const CLOTH_COLORS: Array<{ name: string; hex: string }> = [
  { name: 'Faded red', hex: '#a9452f' },
  { name: 'Sea blue', hex: '#3f6f8c' },
  { name: 'Linen', hex: '#ddd2b8' },
  { name: 'Khaki', hex: '#a8926a' },
  { name: 'Palm green', hex: '#55704a' },
  { name: 'Mustard', hex: '#c09a3e' },
  { name: 'Plum', hex: '#6a4c78' },
  { name: 'Charcoal', hex: '#3d3d40' },
];

/** Hair styles. Every body has its own fitted version of each (see scripts/blender/make_characters.py). */
export const HAIR_STYLES: Array<{ id: string; name: string; mesh: Partial<Record<BodyType, string>> }> = [
  ...[
    ['short', 'Short'],
    ['buzzed', 'Buzzed'],
    ['ponytail', 'Ponytail'],
    ['bob', 'Bob'],
    ['long', 'Long'],
    ['braids', 'Braids'],
    ['afro', 'Afro'],
  ].map(([id, name]) => ({ id, name, mesh: { male: `${id}_male`, female: `${id}_female` } })),
  { id: 'none', name: 'None', mesh: {} },
];

/** Styles from earlier versions, and what they became. */
const OLD_STYLES: Record<string, string> = { buns: 'ponytail' };

/** Styles offered for a body. */
export function hairStylesFor(body: BodyType) {
  return HAIR_STYLES.filter((s) => s.id === 'none' || s.mesh[body]);
}

/** The hair mesh for a look (null: no hair). */
export function hairMesh(look: CharacterLook): string | null {
  return HAIR_STYLES.find((s) => s.id === look.hair)?.mesh[look.body] ?? null;
}

const DEFAULT_HAIR: Record<BodyType, string> = { male: 'short', female: 'ponytail' };

export const DEFAULT_LOOK: CharacterLook = { body: 'male', skin: 1, hair: 'short', hairColor: 1, shirt: 0, shorts: 3 };

/** The same look on another body: the hair style changes if that body doesn't have it. */
export function withBody(look: CharacterLook, body: BodyType): CharacterLook {
  const hair = hairStylesFor(body).some((s) => s.id === look.hair) ? look.hair : DEFAULT_HAIR[body];
  return { ...look, body, hair };
}

/** The style if this body has it, else the body's default. */
function hairFor(body: BodyType, hair: string | undefined): string {
  return hairStylesFor(body).some((s) => s.id === hair) ? hair! : DEFAULT_HAIR[body];
}

/** A look from saved (untrusted) data: unknown or missing fields get defaults. */
export function sanitizeLook(data: unknown): CharacterLook {
  const d = (data && typeof data === 'object' ? data : {}) as Partial<Record<keyof CharacterLook, unknown>>;
  const index = (v: unknown, n: number, fallback: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < n ? (v as number) : fallback);
  const body: BodyType = d.body === 'female' ? 'female' : d.body === 'male' ? 'male' : DEFAULT_LOOK.body;
  return {
    body,
    skin: index(d.skin, SKIN_TONES.length, DEFAULT_LOOK.skin),
    hair: hairFor(body, typeof d.hair === 'string' ? (OLD_STYLES[d.hair] ?? d.hair) : undefined),
    hairColor: index(d.hairColor, HAIR_COLORS.length, DEFAULT_LOOK.hairColor),
    shirt: index(d.shirt, CLOTH_COLORS.length, DEFAULT_LOOK.shirt),
    shorts: index(d.shorts, CLOTH_COLORS.length, DEFAULT_LOOK.shorts),
  };
}
