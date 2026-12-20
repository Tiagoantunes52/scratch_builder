import * as THREE from 'three';
import { receiveGroundLight } from '../../world/groundLight';
import { merge, paint, place } from '../../world/models/util';

/** Tools the character holds while working. */
export type PropKind = 'axe' | 'spear' | 'hammerstone';

const WOOD = '#7a5a3a';
const STONE = '#6f6a63';
const FLINT = '#4d4b4f';
const LASHING = '#b59b6a';

const material = receiveGroundLight(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));

function cylinder(r: number, from: number, to: number, color: string, sides = 7): THREE.BufferGeometry {
  return paint(place(new THREE.CylinderGeometry(r, r, to - from, sides), [0, (from + to) / 2, 0]), color, 0.05);
}

/**
 * A tool in grip space: the handle runs along +Y (from the little finger to
 * the thumb), the fingers point along +Z, and the fist is at the origin.
 */
export function makeProp(kind: PropKind): THREE.Mesh {
  let geo: THREE.BufferGeometry;
  switch (kind) {
    case 'axe':
      geo = merge([
        cylinder(0.017, -0.09, 0.5, WOOD),
        // Stone head lashed near the top, edge facing forward.
        paint(place(new THREE.IcosahedronGeometry(1, 0), [0, 0.43, 0.06], [0, 0, 0], [0.026, 0.055, 0.1]), STONE, 0.08),
        cylinder(0.024, 0.39, 0.47, LASHING, 8),
      ]);
      break;
    case 'spear':
      geo = merge([
        cylinder(0.014, -0.85, 0.75, WOOD, 6),
        paint(place(new THREE.ConeGeometry(0.03, 0.17, 5), [0, 0.835, 0]), FLINT, 0.08),
        cylinder(0.02, 0.72, 0.78, LASHING, 7),
      ]);
      break;
    case 'hammerstone':
      geo = paint(place(new THREE.DodecahedronGeometry(0.055, 0), [0, 0.01, 0.01], [0.4, 0.2, 0], [1, 0.85, 0.9]), STONE, 0.08);
      break;
  }
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.name = `prop:${kind}`;
  return mesh;
}
