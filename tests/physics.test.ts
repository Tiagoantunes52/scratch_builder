import { beforeAll, describe, expect, it } from 'vitest';
import { HeightField } from '../src/world/HeightField';
import { initPhysics, PhysicsWorld, type CharacterBody } from '../src/world/Physics';
import * as THREE from 'three';

const DT = 1 / 60;
const CHAR = { radius: 0.35, height: 1.75, stepHeight: 0.45, maxSlopeDeg: 48 };

/** 40 m square, 1 m cells; height = fn(x, z). */
function terrain(fn: (x: number, z: number) => number) {
  const size = 40;
  const res = 40;
  const v = res + 1;
  const h = new Float32Array(v * v);
  for (let iz = 0; iz < v; iz++) for (let ix = 0; ix < v; ix++) h[iz * v + ix] = fn(-size / 2 + ix, -size / 2 + iz);
  return new HeightField(size, res, h);
}

/** Walk like the player does: gravity plus a horizontal push, for `seconds`. */
function walk(physics: PhysicsWorld, body: CharacterBody, dir: [number, number], speed: number, seconds: number) {
  let velY = 0;
  for (let i = 0; i < seconds / DT; i++) {
    velY -= 18 * DT;
    body.move(dir[0] * speed * DT, velY * DT, dir[1] * speed * DT, velY <= 0);
    if (body.grounded && velY < 0) velY = 0;
    physics.step(DT);
  }
}

beforeAll(async () => {
  await initPhysics();
});

describe('Physics (Rapier)', () => {
  it('mesh colliders (big rocks) can be stood on and block walking', () => {
    const physics = new PhysicsWorld(terrain(() => 0));
    // A 4 × 4 m slab, 1 m high, as triangles: top plus four sides.
    const v = [-2, 0, -2, 2, 0, -2, 2, 0, 2, -2, 0, 2, -2, 1, -2, 2, 1, -2, 2, 1, 2, -2, 1, 2];
    const quads = [
      [4, 7, 6, 5],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ];
    const idx = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
    physics.add({ kind: 'mesh', vertices: new Float32Array(v), indices: new Uint32Array(idx) }, 'scenery:test');
    expect(physics.groundHeight(0, 0)).toBeCloseTo(1, 2);
    const body = physics.createCharacter(CHAR);
    body.teleport(-6, 0, 0);
    walk(physics, body, [1, 0], 4, 2);
    // Too high to step up (1 m > 0.45 m): stopped at the slab's side.
    expect(body.feet.x).toBeLessThan(-2);
    expect(body.feet.y).toBeLessThan(0.1);
  });

  it('terrain collider matches the heightfield the mesh uses', () => {
    const hf = terrain((x, z) => Math.sin(x * 0.3) * 2 + Math.cos(z * 0.2) * 1.5);
    const physics = new PhysicsWorld(hf);
    for (const [x, z] of [
      [1.3, -4.7],
      [-7.2, 3.9],
      [12.5, 12.5],
    ]) {
      expect(physics.groundHeight(x, z)).toBeCloseTo(hf.heightAt(x, z), 3);
    }
  });

  it('a character lands on the ground and walks on it', () => {
    const physics = new PhysicsWorld(terrain(() => 0));
    const body = physics.createCharacter(CHAR);
    body.teleport(0, 3, 0);
    walk(physics, body, [1, 0], 4, 1.5);
    expect(body.feet.y).toBeLessThan(0.1);
    expect(body.feet.y).toBeGreaterThan(-0.05);
    expect(body.feet.x).toBeGreaterThan(4);
  });

  it('walls stop the character', () => {
    const physics = new PhysicsWorld(terrain(() => 0));
    physics.add({ kind: 'box', minX: 2, maxX: 2.3, minY: 0, maxY: 2.4, minZ: -3, maxZ: 3 }, 'piece:1');
    const body = physics.createCharacter(CHAR);
    body.teleport(0, 0, 0);
    walk(physics, body, [1, 0], 4, 2);
    expect(body.feet.x).toBeLessThan(2 - 0.3);
  });

  it('steps lead up onto a deck', () => {
    const physics = new PhysicsWorld(terrain(() => 0));
    // Deck from x = 4..6 at 1.3 m, steps from x = 2..4 rising towards it.
    physics.add({ kind: 'box', minX: 4, maxX: 6, minY: 1.05, maxY: 1.3, minZ: -1, maxZ: 1 }, 'piece:1');
    physics.add({ kind: 'ramp', minX: 2, maxX: 4, minZ: -0.8, maxZ: 0.8, yLow: 0, yHigh: 1.3, axis: 'x', dir: 1 }, 'piece:2');
    const body = physics.createCharacter(CHAR);
    body.teleport(0, 0, 0);
    walk(physics, body, [1, 0], 3, 2);
    expect(body.feet.x).toBeGreaterThan(4.2);
    expect(body.feet.y).toBeCloseTo(1.3, 1);
  });

  it('small ledges are stepped over, tall ones block', () => {
    const physics = new PhysicsWorld(terrain(() => 0));
    physics.add({ kind: 'box', minX: 2, maxX: 4, minY: 0, maxY: 0.3, minZ: -2, maxZ: 2 }, 'a');
    physics.add({ kind: 'box', minX: 8, maxX: 10, minY: 0, maxY: 1.0, minZ: -2, maxZ: 2 }, 'b');
    const body = physics.createCharacter(CHAR);
    body.teleport(0, 0, 0);
    walk(physics, body, [1, 0], 3, 1.2);
    expect(body.feet.y).toBeCloseTo(0.3, 1);
    walk(physics, body, [1, 0], 3, 3);
    expect(body.feet.x).toBeLessThan(8);
  });

  it('cliffs steeper than the slope limit cannot be climbed', () => {
    // 60° slope starting at x = 2.
    const physics = new PhysicsWorld(terrain((x) => Math.max(0, x - 2) * Math.tan((60 * Math.PI) / 180)));
    const body = physics.createCharacter(CHAR);
    body.teleport(0, 0, 0);
    walk(physics, body, [1, 0], 4, 3);
    expect(body.feet.y).toBeLessThan(1);
  });

  it('aiming ignores trees but hits buildings; removed pieces disappear', () => {
    const physics = new PhysicsWorld(terrain(() => 0));
    physics.add({ kind: 'circle', x: 0, z: 3, r: 0.5, yMin: 0, yMax: 6 }, 'node:7');
    const wall = physics.add({ kind: 'box', minX: -1, maxX: 1, minY: 0, maxY: 2.4, minZ: 6, maxZ: 6.3 }, 'piece:3');
    const ray = () => physics.raycast(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), 20);
    expect(ray()?.collider?.owner).toBe('piece:3');
    expect(ray()?.distance).toBeCloseTo(6, 1);
    physics.remove(wall);
    expect(ray()).toBeNull();
  });

  it('overlap queries find trees and skip the terrain', () => {
    const physics = new PhysicsWorld(terrain(() => 0));
    physics.add({ kind: 'circle', x: 5, z: 5, r: 0.4, yMin: 0, yMax: 5 }, 'node:1');
    expect(physics.overlapsCircle(5.6, 5, 0.5, 0, 2)).toBe(true);
    expect(physics.overlapsCircle(8, 8, 0.5, 0, 2)).toBe(false);
    expect(physics.overlapsCircle(5, 5, 0.5, 0, 2, (o) => !!o?.startsWith('node:'))).toBe(false);
    expect(physics.ownersInBox({ x: 4, y: -1, z: 4 }, { x: 6, y: 3, z: 6 })).toEqual(['node:1']);
  });
});
