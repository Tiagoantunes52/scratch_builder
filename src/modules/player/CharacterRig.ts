import * as THREE from 'three';
import { receiveGroundLight } from '../../world/groundLight';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { CharacterAssets } from '../../assets/AssetLibrary';
import type { PlayerAnim } from '../../services';
import { CLOTH_COLORS, HAIR_COLORS, hairMesh, SKIN_TONES, type CharacterLook } from './look';
import { makeProp, type PropKind } from './props';

/**
 * Turns clips made on the clip skeleton into clips for a body whose bones have
 * other rest orientations (about 0.1 s for all clips, once per body). Bones
 * match by name.
 */
function retargeter(body: THREE.Object3D, skeleton: THREE.Object3D | null): ((clip: THREE.AnimationClip) => THREE.AnimationClip) | null {
  let target: THREE.SkinnedMesh | undefined;
  body.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) target ??= o as THREE.SkinnedMesh;
  });
  if (!target || !skeleton) return null;
  // The clip file is a bare skeleton: its joints load as plain objects, so give them a skeleton.
  const source = skeleton as THREE.Object3D & { skeleton?: THREE.Skeleton };
  if (!source.skeleton) {
    const joints: THREE.Object3D[] = [];
    skeleton.traverse((o) => o !== skeleton && o.name && joints.push(o));
    source.skeleton = new THREE.Skeleton(joints as THREE.Bone[]);
  }
  // Both in their rest pose, with world matrices: they were never added to a scene.
  skeleton.updateMatrixWorld(true);
  body.updateMatrixWorld(true);
  const mesh = target;
  return (clip) => {
    // getBoneName must be given: without it, retarget() looks every bone up as `undefined`.
    const out = SkeletonUtils.retargetClip(mesh, source as THREE.Object3D, clip, { hip: 'pelvis', fps: 30, getBoneName: (bone) => bone.name });
    out.name = clip.name;
    // Its tracks address the skinned mesh's bones (.bones[pelvis]); the game animates the whole figure, by bone name.
    for (const track of out.tracks) track.name = track.name.replace(/^\.bones\[([^\]]+)\]/, '$1');
    return out;
  };
}

export interface PlayerAnimState {
  /** Horizontal speed (m/s). */
  speed: number;
  /** Vertical speed (m/s), for jumps. */
  velY: number;
  swimming: boolean;
  /** How far the water surface is above the feet (when swimming). */
  surfaceAbove?: number;
  grounded: boolean;
  anim: PlayerAnim;
}

/**
 * How each activity is animated.
 *   loop – repeat the clip; with a known work time, a whole number of times.
 *   fit  – play part of the clip ([from, to] seconds), stretched to the work time.
 *   once – play the clip once at its own speed.
 *   hold – freeze on one frame.
 */
export interface ActionSpec {
  clip: string;
  mode: 'loop' | 'fit' | 'once' | 'hold';
  segment?: [number, number];
  speed?: number;
  prop?: PropKind;
  /** Seconds to blend in. */
  fade?: number;
}

export const ACTIONS: Partial<Record<PlayerAnim, ActionSpec>> = {
  work: { clip: 'PickUp_Table', mode: 'loop' },
  chop: { clip: 'TreeChopping_Loop', mode: 'loop', prop: 'axe' },
  knap: { clip: 'TreeChopping_Loop', mode: 'loop', prop: 'hammerstone', speed: 0.85 },
  spear: { clip: 'OverhandThrow', mode: 'loop', prop: 'spear' },
  gather: { clip: 'PickUp_Table', mode: 'loop', speed: 0.8 },
  harvest: { clip: 'Farm_Harvest', mode: 'fit', segment: [0.15, 1.6] },
  pickup: { clip: 'Farm_Harvest', mode: 'fit', segment: [0.15, 1.05] },
  drink: { clip: 'Farm_PlantSeed', mode: 'fit', segment: [0.2, 1.9] },
  craft: { clip: 'Fixing_Kneeling', mode: 'fit', segment: [0.1, 4.2] },
  eat: { clip: 'Consume', mode: 'once' },
  sleep: { clip: 'LayToIdle', mode: 'hold', segment: [0.02, 0.02], fade: 0.6 },
};

const LOCOMOTION = ['Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop'] as const;
/** While swimming, the body is lifted so the head bone (base of the skull) sits this far above the water. */
const HEAD_ABOVE_WATER = 0.04;
const tmp = new THREE.Vector3();

const smooth = (e0: number, e1: number, x: number) => {
  const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

interface RunningAction {
  spec: ActionSpec;
  anim: PlayerAnim;
  /** Seconds since it started. */
  elapsed: number;
  /** Clip seconds per second. */
  rate: number;
  clipLength: number;
}

/**
 * The animated player character: a skinned body from the asset pack, hair on
 * the head bone, clothes tinted to the chosen colours, and a small animation
 * controller that blends clips by speed and activity.
 *
 * Clip times are driven here (not by the mixer's clock): locomotion clips
 * share one stride phase so walk, jog and sprint blend without foot sliding,
 * and work clips are fitted to how long the work takes.
 */
export class CharacterRig {
  readonly root = new THREE.Group();
  private figure: THREE.Object3D | null = null;
  private head: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private clipsByBody = new Map<string, THREE.AnimationClip[]>();
  private weights = new Map<string, number>();
  private clock = new Map<string, number>();
  private props = new Map<PropKind, THREE.Object3D>();
  private look: CharacterLook | null = null;
  private materials: THREE.Material[] = [];

  private phase = 0;
  private idleTime = 0;
  private airTime = 0;
  private landTime = 1;
  private jumped = false;
  private lift = 0;
  private action: RunningAction | null = null;
  private emoteAction: RunningAction | null = null;

  constructor(private readonly assets: CharacterAssets) {}

  setLook(look: CharacterLook): void {
    const prev = this.look;
    this.look = { ...look };
    if (!prev || prev.body !== look.body || prev.hair !== look.hair) this.build();
    this.applyColors();
  }

  /** Start an activity (or go back to moving freely with 'idle'). */
  setAnim(anim: PlayerAnim, duration?: number): void {
    const spec = ACTIONS[anim];
    if (!spec || !this.clipLength(spec.clip)) {
      this.action = null;
      return;
    }
    this.action = this.start(anim, spec, duration);
  }

  /** A short gesture played over standing still (interrupted by moving). */
  emote(anim: PlayerAnim): void {
    const spec = ACTIONS[anim];
    if (spec && this.clipLength(spec.clip)) this.emoteAction = this.start(anim, spec);
  }

  /** The tool currently in hand, if any (for tests). */
  get heldProp(): PropKind | null {
    for (const [kind, prop] of this.props) if (prop.visible) return kind;
    return null;
  }

  /** Current blend weights by clip name (for tests and debugging). */
  get blend(): Record<string, number> {
    return Object.fromEntries([...this.weights].filter(([, w]) => w > 0.01).map(([k, w]) => [k, +w.toFixed(2)]));
  }

  private start(anim: PlayerAnim, spec: ActionSpec, duration?: number): RunningAction {
    const length = this.clipLength(spec.clip);
    const work = duration && duration > 0 ? duration : 0;
    let rate = spec.speed ?? 1;
    if (spec.mode === 'loop' && work) {
      // A whole number of swings in the time the work takes.
      const cycles = Math.max(1, Math.round((work * rate) / length));
      rate = (cycles * length) / work;
    } else if (spec.mode === 'fit' && spec.segment) {
      const span = spec.segment[1] - spec.segment[0];
      rate = THREE.MathUtils.clamp(span / (work || span), 0.6, 2.2);
    }
    return { spec, anim, elapsed: 0, rate, clipLength: length };
  }

  private clipLength(name: string): number {
    return this.assets.clips.find((c) => c.name === name)?.duration ?? 0;
  }

  // ------------------------------------------------------------------ building

  private build() {
    const look = this.look!;
    const bodies = this.assets.bodies;
    const body = bodies[look.body] ? look.body : Object.keys(bodies)[0];
    if (this.figure) {
      // Geometry is shared with the loaded asset; only the per-figure copies go.
      this.root.remove(this.figure);
      this.mixer?.stopAllAction();
      this.mixer?.uncacheRoot(this.figure);
      for (const m of this.materials) m.dispose();
    }
    const figure = SkeletonUtils.clone(bodies[body]);
    this.materials = [];
    figure.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const mesh = o as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Skinned bounds are the rest pose; lying down or reaching would get culled.
        mesh.frustumCulled = false;
        mesh.material = receiveGroundLight((mesh.material as THREE.Material).clone());
        this.materials.push(mesh.material);
      }
    });

    // Hair follows the head bone.
    const head = figure.getObjectByName('Head');
    const meshes = [hairMesh(look)].filter((s): s is string => !!s);
    for (const style of meshes) {
      const src = this.assets.hair?.getObjectByName(style);
      if (!head || !src) continue;
      const hair = src.clone();
      const madeFor = this.assets.meta.hair.styles[style];
      // Styles fit the head they were modelled on; nudge them for the other body.
      // (Wrapped: the node's own transform undoes vertex compression and must stay.)
      const holder = new THREE.Group();
      if (madeFor && madeFor !== body) holder.scale.setScalar(madeFor === 'male' ? 0.95 : 1.05);
      holder.add(hair);
      hair.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const mesh = o as THREE.Mesh;
          mesh.castShadow = true;
          mesh.frustumCulled = false;
          mesh.material = receiveGroundLight((mesh.material as THREE.Material).clone());
          mesh.material.name = 'hair';
          this.materials.push(mesh.material);
        }
      });
      head.add(holder);
    }

    // Tools are parented to the right hand, lined up with the fist.
    this.props.clear();
    const hand = figure.getObjectByName('hand_r');
    if (hand) {
      figure.updateMatrixWorld(true);
      const grip = gripFrame(figure, hand);
      for (const kind of ['axe', 'spear', 'hammerstone'] as PropKind[]) {
        const holder = new THREE.Group();
        holder.matrixAutoUpdate = false;
        holder.matrix.copy(grip);
        holder.add(makeProp(kind));
        holder.visible = false;
        hand.add(holder);
        this.props.set(kind, holder);
      }
    }

    this.figure = figure;
    this.head = head ?? null;
    this.root.add(figure);
    this.mixer = new THREE.AnimationMixer(figure);
    this.actions.clear();
    for (const clip of this.clipsFor(body)) {
      const action = this.mixer.clipAction(clip);
      action.timeScale = 0; // times are set by update()
      action.setEffectiveWeight(this.weights.get(clip.name) ?? 0);
      action.play();
      this.actions.set(clip.name, action);
    }
    if (![...this.weights.values()].some((w) => w > 0)) this.weights.set('Idle_Loop', 1);
    // Pose it now: the game may be paused (Character panel), so no update runs.
    this.applyPose();
  }

  /** Push the current weights and clip times to the mixer. */
  private applyPose() {
    if (!this.mixer) return;
    let total = 0;
    for (const w of this.weights.values()) total += w;
    for (const [name, action] of this.actions) {
      action.setEffectiveWeight((this.weights.get(name) ?? 0) / (total || 1));
      action.time = this.clock.get(name) ?? 0;
    }
    this.mixer.update(0);
  }

  /** Clips with the pelvis height scaled to this body, so the feet stay on the ground. */
  private clipsFor(body: string): THREE.AnimationClip[] {
    let clips = this.clipsByBody.get(body);
    if (!clips) {
      const meta = this.assets.meta;
      const k = (meta.bodies[body]?.pelvisHeight ?? meta.anims.pelvisHeight) / meta.anims.pelvisHeight;
      const fit = meta.bodies[body]?.retarget ? retargeter(this.assets.bodies[body], this.assets.skeleton) : null;
      clips = this.assets.clips.map((c) => {
        const clip = fit ? fit(c) : c.clone();
        for (const track of clip.tracks) {
          if (track.name.endsWith('pelvis.position')) track.values = track.values.map((v) => v * k);
        }
        return clip;
      });
      this.clipsByBody.set(body, clips);
    }
    return clips;
  }

  private applyColors() {
    const look = this.look!;
    const skin = SKIN_TONES[look.skin]?.rgb ?? [1, 1, 1];
    const hair = HAIR_COLORS[look.hairColor]?.hex ?? '#3b2618';
    for (const mat of this.materials) {
      const m = mat as THREE.MeshStandardMaterial;
      if (!m.color) continue;
      if (m.name === 'skin') m.color.setRGB(skin[0], skin[1], skin[2]);
      else if (m.name === 'hair' || m.name === 'brows') m.color.set(hair);
      else if (m.name === 'shirt') m.color.set(CLOTH_COLORS[look.shirt]?.hex ?? '#a9452f');
      else if (m.name === 'shorts') m.color.set(CLOTH_COLORS[look.shorts]?.hex ?? '#a8926a');
    }
  }

  // ----------------------------------------------------------------- animation

  update(dt: number, s: PlayerAnimState): void {
    if (!this.mixer || !(dt >= 0)) return;
    const target = new Map<string, number>();
    const add = (clip: string, w: number) => w > 0 && target.set(clip, (target.get(clip) ?? 0) + w);
    const tick = (clip: string, rate: number) => {
      const len = this.clipLength(clip) || 1;
      this.clock.set(clip, ((this.clock.get(clip) ?? 0) + dt * rate) % len);
    };
    let fade = 0.18;
    let liftTarget = 0;
    let prop: PropKind | null = null;

    // Air time decides between running and jumping poses (ignore tiny hops off bumps).
    if (s.grounded || s.swimming) {
      if (this.airTime > 0.3) this.landTime = 0;
      this.airTime = 0;
      this.jumped = false;
    } else {
      if (this.airTime === 0 && s.velY > 1) this.jumped = true;
      this.airTime += dt;
    }
    this.landTime += dt;

    const action = s.anim !== 'idle' && s.anim !== 'none' && this.action?.anim === s.anim ? this.action : null;
    if (!action) this.action = null;
    if (this.emoteAction && (action || s.swimming || s.speed > 0.6 || !s.grounded)) this.emoteAction = null;
    const act = action ?? this.emoteAction;

    if (act) {
      act.elapsed += dt;
      const { spec } = act;
      let time: number;
      if (spec.mode === 'hold') time = spec.segment?.[0] ?? 0;
      else if (spec.mode === 'fit' && spec.segment) time = Math.min(spec.segment[1], spec.segment[0] + act.elapsed * act.rate);
      else if (spec.mode === 'once') time = Math.min(act.clipLength, act.elapsed * act.rate);
      else time = (act.elapsed * act.rate) % act.clipLength;
      this.clock.set(spec.clip, time);
      add(spec.clip, 1);
      fade = spec.fade ?? 0.2;
      prop = spec.prop ?? null;
      if (act === this.emoteAction && act.elapsed * act.rate >= act.clipLength) this.emoteAction = null;
      this.idleTime = 0;
    } else if (s.swimming) {
      const fwd = smooth(0.2, 1.2, s.speed);
      add('Swim_Idle_Loop', 1 - fwd);
      add('Swim_Fwd_Loop', fwd);
      tick('Swim_Idle_Loop', 1);
      tick('Swim_Fwd_Loop', THREE.MathUtils.clamp(s.speed / this.speed('Swim_Fwd_Loop', 2.2), 0.7, 1.5));
      liftTarget = this.swimLift(s.surfaceAbove ?? 1.25);
      fade = 0.35;
      this.idleTime = 0;
    } else if (!s.grounded && (this.jumped || this.airTime > 0.15)) {
      if (this.jumped && this.airTime < 0.45) {
        this.clock.set('Jump_Start', Math.min(0.6, 0.06 + this.airTime));
        add('Jump_Start', 1);
      } else {
        tick('Jump_Loop', 1);
        add('Jump_Loop', 1);
      }
      fade = 0.12;
      this.idleTime = 0;
    } else {
      this.locomotion(dt, s.speed, add, tick);
      // Landing: a quick dip that blends back into running or standing.
      if (this.landTime < 0.45) {
        const w = 0.7 * (1 - this.landTime / 0.45);
        for (const [k, v] of target) target.set(k, v * (1 - w));
        this.clock.set('Jump_Land', 0.12 + this.landTime * 0.9);
        add('Jump_Land', w);
        fade = 0.08;
      }
    }

    // Blend current weights towards the targets (both sum to 1, so the pose is never mixed with the bind pose).
    const k = 1 - Math.exp(-dt / Math.max(0.01, fade));
    for (const name of new Set([...this.weights.keys(), ...target.keys()])) {
      const w = this.weights.get(name) ?? 0;
      const next = w + ((target.get(name) ?? 0) - w) * k;
      this.weights.set(name, next < 0.002 ? 0 : next);
    }
    this.applyPose();

    for (const [kind, holder] of this.props) holder.visible = kind === prop && (this.weights.get(act?.spec.clip ?? '') ?? 0) > 0.4;
    this.lift += (liftTarget - this.lift) * (1 - Math.exp(-dt * 5));
    this.root.position.y = this.lift;
  }

  /** Lift that puts the head just above the water, for the pose as it is now. */
  private swimLift(surfaceAbove: number): number {
    if (!this.head) return surfaceAbove - 0.3;
    this.root.updateMatrixWorld(true);
    const headY = this.root.worldToLocal(this.head.getWorldPosition(tmp)).y;
    return surfaceAbove + HEAD_ABOVE_WATER - headY;
  }

  /** Ground speed of a moving clip from the manifest (m/s). */
  private speed(clip: string, fallback: number): number {
    return this.assets.meta.anims.speeds[clip] ?? fallback;
  }

  private locomotion(dt: number, speed: number, add: (c: string, w: number) => void, tick: (c: string, r: number) => void) {
    const moving = smooth(0.05, 0.4, speed);
    const jog = smooth(1.4, 2.6, speed);
    const sprint = smooth(5.4, 6.8, speed);
    const w = { Walk_Loop: moving * (1 - jog), Jog_Fwd_Loop: moving * jog * (1 - sprint), Sprint_Loop: moving * jog * sprint };
    const scale = {
      Walk_Loop: THREE.MathUtils.clamp(speed / this.speed('Walk_Loop', 1), 0.6, 2.2),
      Jog_Fwd_Loop: THREE.MathUtils.clamp(speed / this.speed('Jog_Fwd_Loop', 5.4), 0.5, 1.4),
      Sprint_Loop: THREE.MathUtils.clamp(speed / this.speed('Sprint_Loop', 8.2), 0.6, 1.4),
    };
    // One shared stride phase: cycles per second is the weighted mix of each clip's.
    let rate = 0;
    let sum = 0;
    for (const clip of LOCOMOTION) {
      rate += w[clip] * (scale[clip] / (this.clipLength(clip) || 1));
      sum += w[clip];
    }
    if (sum > 0) this.phase = (this.phase + (dt * rate) / sum) % 1;
    for (const clip of LOCOMOTION) {
      this.clock.set(clip, this.phase * this.clipLength(clip));
      add(clip, w[clip]);
    }

    // Standing still: idle, and now and then fold the arms.
    this.idleTime = moving > 0.5 ? 0 : this.idleTime + dt;
    const folded = this.idleTime > 9 && this.idleTime % 24 > 9 ? 1 : 0;
    tick('Idle_Loop', 1);
    tick('Idle_FoldArms_Loop', 1);
    add('Idle_Loop', (1 - moving) * (1 - folded));
    add('Idle_FoldArms_Loop', (1 - moving) * folded);
  }
}

/**
 * Where a handle sits in the right fist, as a matrix in the hand bone's space:
 * +Y along the knuckles towards the thumb, +Z along the fingers, origin inside
 * the fist. Worked out from the finger bones in the rest pose.
 */
function gripFrame(figure: THREE.Object3D, hand: THREE.Object3D): THREE.Matrix4 {
  const pos = (name: string) => {
    const o = figure.getObjectByName(name);
    return o ? new THREE.Vector3().setFromMatrixPosition(o.matrixWorld) : null;
  };
  const wrist = new THREE.Vector3().setFromMatrixPosition(hand.matrixWorld);
  const index = pos('index_01_r') ?? wrist.clone().add(new THREE.Vector3(0, 0, 0.04));
  const pinky = pos('pinky_01_r') ?? wrist.clone().add(new THREE.Vector3(0, 0, -0.04));
  const middle = pos('middle_01_r') ?? wrist.clone().add(new THREE.Vector3(-0.08, 0, 0));
  const y = index.clone().sub(pinky).normalize();
  const fingers = middle.clone().sub(wrist);
  const z = fingers.clone().addScaledVector(y, -fingers.dot(y)).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  // The palm faces down in the rest pose: the handle sits a little to that side.
  const palm = x.y < 0 ? x.clone() : x.clone().negate();
  const center = wrist.clone().lerp(middle, 0.85).addScaledVector(palm, 0.03);
  const world = new THREE.Matrix4().makeBasis(x, y, z).setPosition(center);
  return new THREE.Matrix4().copy(hand.matrixWorld).invert().multiply(world);
}
