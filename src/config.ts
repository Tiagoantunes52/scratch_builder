/** Tuning values in one place. Gameplay feel lives here, not in system code. */
export const CONFIG = {
  world: {
    /** Square area covered by the terrain heightfield, in metres. */
    size: 460,
    /** Heightfield cells per side. */
    resolution: 300,
    islandRadius: 125,
    /** Player can't swim further than this from the centre. */
    boundsRadius: 200,
  },
  time: {
    /** Real seconds per in-game day. 16 min → 1 game hour = 40 s. */
    dayLengthSeconds: 16 * 60,
    startHour: 7,
    /** Real semi-diurnal tide: two highs and two lows per ~24.8 h. */
    tidePeriodHours: 12.42,
    tideAmplitude: 0.55,
    sleepFromHour: 18,
    wakeHour: 6.5,
  },
  player: {
    walkSpeed: 4.4,
    sprintSpeed: 7.2,
    swimSpeed: 2.4,
    wadeSlowdown: 0.65,
    jumpSpeed: 5.4,
    gravity: 18,
    radius: 0.35,
    height: 1.75,
    stepHeight: 0.45,
    /** Steepest slope you can walk up (degrees); steeper ground makes you slide. */
    maxSlopeDeg: 48,
    /** Water deeper than this (from feet) makes the player swim. */
    swimDepth: 1.25,
    wadeDepth: 0.45,
    interactRadius: 2.6,
  },
  camera: {
    distance: 8,
    minDistance: 3,
    maxDistance: 18,
    minPitch: 0.08,
    maxPitch: 1.25,
    sensitivity: 0.005,
  },
  needs: {
    /** Points per in-game hour (100 = full). */
    hungerPerHour: 100 / 36,
    thirstPerHour: 100 / 24,
    /** Health lost per hour while starving or dehydrated. */
    starvingDamagePerHour: 30,
    healthRegenPerHour: 8,
    staminaDrainPerSecond: 16,
    staminaRegenPerSecond: 12,
    /** Needs after collapsing and waking up. */
    collapseRestore: { health: 50, hunger: 40, thirst: 40 },
    sleepCost: { hunger: 10, thirst: 15 },
  },
  building: {
    cellSize: 2,
    wallHeight: 2.4,
    stiltClearance: 1.1,
    /** Platforms must stay above high tide by this much. */
    minDeckAboveSea: 1.3,
    maxStiltLength: 3.4,
    /** Steps steeper than ~47° would be too steep to walk up. */
    maxRampDrop: 2.15,
    refundFraction: 0.5,
  },
  save: {
    key: 'scratch_builder.save.v1',
    autosaveSeconds: 60,
  },
} as const;

export type GameConfig = typeof CONFIG;
