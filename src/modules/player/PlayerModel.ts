import * as THREE from 'three';
import type { CharacterAssets } from '../../assets/AssetLibrary';
import { damp } from '../../core/math';
import type { PlayerAnim } from '../../services';
import { CharacterRig, type PlayerAnimState } from './CharacterRig';
import type { CharacterLook } from './look';

export type { PlayerAnimState };

const mat = (color: string) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true });
const SKIN = mat('#c98b62');
const SHIRT = mat('#c4553e');
const SHORTS = mat('#d8c7a0');
const STRAW = mat('#dcbc6e');
const DARK = mat('#2a211c');

function box(w: number, h: number, d: number, material: THREE.Material, y: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.y = y;
  m.castShadow = true;
  return m;
}

/**
 * The player's body: the animated character when its art loaded, otherwise a
 * blocky stand-in with procedural animation (tests, or a build without assets).
 */
export class PlayerModel {
  readonly group = new THREE.Group();
  private blocky = new BlockyFigure();
  rig: CharacterRig | null = null;

  constructor() {
    this.group.add(this.blocky.group);
  }

  /** Switch to the animated character (no-op without its art). */
  useCharacter(assets: CharacterAssets | null | undefined, look: CharacterLook): void {
    if (!assets) return;
    this.rig = new CharacterRig(assets);
    this.rig.setLook(look);
    this.group.remove(this.blocky.group);
    this.group.add(this.rig.root);
  }

  setLook(look: CharacterLook): void {
    this.rig?.setLook(look);
  }

  setAnim(anim: PlayerAnim, duration?: number): void {
    this.rig?.setAnim(anim, duration);
  }

  emote(anim: PlayerAnim): void {
    this.rig?.emote(anim);
  }

  animate(dt: number, s: PlayerAnimState): void {
    if (this.rig) this.rig.update(dt, s);
    else this.blocky.animate(dt, s);
  }
}

/** Blocky castaway with procedural animation (the fallback body). */
class BlockyFigure {
  readonly group = new THREE.Group();
  private body = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private head = new THREE.Group();
  private phase = 0;
  private t = 0;
  private tilt = 0;
  private bend = 0;
  /** Swimming lies the body flat at the surface (feet hang ~1.25 m below it). */
  private lift = 0;

  constructor() {
    this.group.add(this.body);

    for (const [leg, x] of [
      [this.legL, -0.11],
      [this.legR, 0.11],
    ] as const) {
      leg.position.set(x, 0.85, 0);
      leg.add(box(0.17, 0.36, 0.2, SHORTS, -0.18), box(0.14, 0.5, 0.16, SKIN, -0.6));
      this.body.add(leg);
    }

    const torso = new THREE.Group();
    torso.position.y = 0.85;
    torso.add(box(0.44, 0.56, 0.26, SHIRT, 0.28));
    this.body.add(torso);

    for (const [arm, x] of [
      [this.armL, -0.3],
      [this.armR, 0.3],
    ] as const) {
      arm.position.set(x, 1.36, 0);
      arm.add(box(0.13, 0.26, 0.14, SHIRT, -0.12), box(0.11, 0.34, 0.12, SKIN, -0.42));
      this.body.add(arm);
    }

    this.head.position.y = 1.6;
    const skull = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 1), SKIN);
    skull.castShadow = true;
    const eyeL = box(0.035, 0.035, 0.02, DARK, 0.02);
    eyeL.position.set(-0.06, 0.02, 0.15);
    const eyeR = box(0.035, 0.035, 0.02, DARK, 0.02);
    eyeR.position.set(0.06, 0.02, 0.15);
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.03, 12), STRAW);
    brim.position.y = 0.1;
    brim.castShadow = true;
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.17, 0.13, 10), STRAW);
    crown.position.y = 0.18;
    crown.castShadow = true;
    this.head.add(skull, eyeL, eyeR, brim, crown);
    this.body.add(this.head);
  }

  animate(dt: number, state: PlayerAnimState): void {
    const s = { ...state, anim: blockyAnim(state.anim) };
    this.t += dt;
    const moving = s.speed > 0.2;
    this.phase += dt * (moving ? 2.4 + s.speed * 1.1 : 0);
    const swing = moving ? Math.min(1, s.speed / 4) : 0;
    const k = damp(12, dt);

    let legL = Math.sin(this.phase) * 0.7 * swing;
    let legR = -legL;
    let armL = -legL * 0.8;
    let armR = -legR * 0.8;
    let armSpreadL = 0;
    let armSpreadR = 0;
    let tilt = 0;
    let bend = 0;
    let bob = moving ? Math.abs(Math.sin(this.phase)) * 0.05 * swing : Math.sin(this.t * 2) * 0.008;

    if (s.swimming) {
      tilt = 1.15;
      legL = Math.sin(this.t * 8) * 0.35;
      legR = -legL;
      armL = -2.2 + Math.sin(this.t * 3.2) * 1.2;
      armR = -2.2 + Math.sin(this.t * 3.2 + Math.PI) * 1.2;
      bob = Math.sin(this.t * 2.2) * 0.04;
    } else if (s.anim === 'work') {
      armR = -2.3 + (Math.sin(this.t * 9) * 0.5 + 0.5) * 1.9;
      armL = -0.6;
      bend = 0.15;
    } else if (s.anim === 'gather') {
      bend = 0.55;
      armL = -1.0 + Math.sin(this.t * 7) * 0.25;
      armR = -1.0 + Math.sin(this.t * 7 + 1.5) * 0.25;
      legL = 0.25;
      legR = 0.25;
    } else if (s.anim === 'drink') {
      bend = 0.85;
      armL = -1.4;
      armR = -1.4;
      armSpreadL = 0.25;
      armSpreadR = -0.25;
      legL = 0.6;
      legR = 0.6;
    } else if (!s.grounded) {
      legL = 0.5;
      legR = -0.2;
      armL = -0.4;
      armR = -0.4;
      armSpreadL = -0.5;
      armSpreadR = 0.5;
    }

    this.tilt += (tilt - this.tilt) * damp(6, dt);
    this.bend += (bend - this.bend) * k;
    this.lift += ((s.swimming ? 0.9 : 0) - this.lift) * damp(6, dt);
    this.body.rotation.x = this.tilt + this.bend;
    this.body.position.y = bob - this.bend * 0.25 + this.lift;
    this.legL.rotation.x += (legL - this.legL.rotation.x) * k;
    this.legR.rotation.x += (legR - this.legR.rotation.x) * k;
    this.armL.rotation.x += (armL - this.armL.rotation.x) * k;
    this.armR.rotation.x += (armR - this.armR.rotation.x) * k;
    this.armL.rotation.z += (armSpreadL - this.armL.rotation.z) * k;
    this.armR.rotation.z += (armSpreadR - this.armR.rotation.z) * k;
  }
}

/** The stand-in only knows three motions. */
function blockyAnim(anim: PlayerAnim): 'work' | 'gather' | 'drink' | 'idle' {
  switch (anim) {
    case 'work':
    case 'chop':
    case 'knap':
    case 'spear':
    case 'craft':
      return 'work';
    case 'gather':
    case 'harvest':
    case 'pickup':
      return 'gather';
    case 'drink':
      return 'drink';
    default:
      return 'idle';
  }
}
