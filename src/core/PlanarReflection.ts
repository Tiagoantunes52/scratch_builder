import * as THREE from 'three';
import { REFLECTION_LAYER } from './layers';

const UP = new THREE.Vector3(0, 1, 0);
const look = new THREE.Vector3();
const plane = new THREE.Plane();
const clip = new THREE.Vector4();
const q = new THREE.Vector4();
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

/**
 * The scene as seen in a flat mirror at the sea's level, drawn at a lower
 * resolution. Only objects on REFLECTION_LAYER take part (and lights must be
 * on it too). Mipmapped, so the water can blur it where it's rough.
 *
 * The camera maths are three.js's Reflector (MIT, oblique near plane after
 * Lengyel); the idea of drawing only the island at half size comes from
 * Ultra-Water (github.com/IanCadle/Ultra-Water, MIT).
 */
export class PlanarReflection {
  readonly camera = new THREE.PerspectiveCamera();
  readonly target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  /** World position → texture coordinates in `target`. */
  readonly textureMatrix = new THREE.Matrix4();
  private readonly clearColor = new THREE.Color();

  constructor(private readonly scale = 0.5) {
    this.camera.layers.set(REFLECTION_LAYER);
  }

  setSize(width: number, height: number): void {
    this.target.setSize(Math.max(1, Math.floor(width * this.scale)), Math.max(1, Math.floor(height * this.scale)));
  }

  /** Point the mirror camera, and work out `textureMatrix`. */
  aim(camera: THREE.PerspectiveCamera, level: number): void {
    const rc = this.camera;
    camera.updateMatrixWorld();
    const pos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(look);
    rc.position.set(pos.x, 2 * level - pos.y, pos.z);
    rc.up.copy(UP).applyQuaternion(camera.quaternion);
    rc.up.y = -rc.up.y;
    rc.lookAt(rc.position.x + look.x, rc.position.y - look.y, rc.position.z + look.z);
    rc.near = camera.near;
    rc.far = camera.far;
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(camera.projectionMatrix);
    this.textureMatrix.copy(BIAS).multiply(rc.projectionMatrix).multiply(rc.matrixWorldInverse);

    // Cut away everything under the water, right at its surface.
    plane.set(UP, -level).applyMatrix4(rc.matrixWorldInverse);
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const p = rc.projectionMatrix.elements;
    q.set((Math.sign(clip.x) + p[8]) / p[0], (Math.sign(clip.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    p[2] = clip.x;
    p[6] = clip.y;
    p[10] = clip.z + 1;
    p[14] = clip.w;
    rc.projectionMatrixInverse.copy(rc.projectionMatrix).invert();
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, level: number): void {
    this.aim(camera, level);
    const rc = this.camera;

    // Reuse the main view's shadows: drawing them again would also fit them to this camera.
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.getClearColor(this.clearColor);
    const alpha = renderer.getClearAlpha();
    // Empty where nothing is mirrored: the water shows its own sky there.
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, rc);
    renderer.setClearColor(this.clearColor, alpha);
    renderer.shadowMap.autoUpdate = shadows;
  }

  dispose(): void {
    this.target.dispose();
  }
}
