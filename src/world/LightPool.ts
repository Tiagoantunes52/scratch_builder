import * as THREE from 'three';
import { REFLECTION_LAYER } from '../core/layers';

export interface LightSource {
  position: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
  distance: number;
}

/**
 * A fixed number of point lights created up front. Adding lights at runtime
 * forces every material to recompile (a visible hitch), so instead sources
 * (campfires, torches later) borrow the nearest pooled lights each frame.
 */
export class LightPool {
  private lights: THREE.PointLight[] = [];
  private sources = new Set<LightSource>();

  constructor(scene: THREE.Scene, size = 4) {
    for (let i = 0; i < size; i++) {
      const l = new THREE.PointLight(0xffaa55, 0, 12, 1.6);
      l.castShadow = false;
      l.layers.enable(REFLECTION_LAYER);
      scene.add(l);
      this.lights.push(l);
    }
  }

  add(source: LightSource): () => void {
    this.sources.add(source);
    return () => this.sources.delete(source);
  }

  update(focus: THREE.Vector3): void {
    const sorted = [...this.sources].sort((a, b) => a.position.distanceToSquared(focus) - b.position.distanceToSquared(focus));
    this.lights.forEach((light, i) => {
      const s = sorted[i];
      if (!s) {
        light.intensity = 0;
        return;
      }
      light.position.copy(s.position);
      light.color.copy(s.color);
      light.intensity = s.intensity;
      light.distance = s.distance;
    });
  }
}
