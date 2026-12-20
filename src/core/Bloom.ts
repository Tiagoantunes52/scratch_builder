import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

const LEVELS = 5;

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

/** 13 taps in overlapping boxes: small bright dots don't flicker as they move. */
const downShader = /* glsl */ `
  uniform sampler2D tSource;
  uniform vec2 uTexel;
  uniform bool uFirst;
  varying vec2 vUv;
  vec3 tap(float x, float y) { return min(texture2D(tSource, vUv + vec2(x, y) * uTexel).rgb, vec3(60.0)); }
  // Weigh very bright spots down on the first step, or single pixels would flash.
  vec3 box(vec3 a, vec3 b, vec3 c, vec3 d) {
    vec3 m = (a + b + c + d) * 0.25;
    return uFirst ? m / (1.0 + max(m.r, max(m.g, m.b)) * 0.25) : m;
  }
  void main() {
    vec3 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0);
    vec3 d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
    vec3 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0);
    vec3 j = tap(-1.0, 1.0), k = tap(1.0, 1.0), l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
    vec3 sum = box(j, k, l, m) * 0.5 + (box(a, b, d, e) + box(b, c, e, f) + box(d, e, g, h) + box(e, f, h, i)) * 0.125;
    gl_FragColor = vec4(sum, 1.0);
  }
`;

const upShader = /* glsl */ `
  uniform sampler2D tSource;
  uniform vec2 uTexel;
  varying vec2 vUv;
  vec3 tap(float x, float y) { return texture2D(tSource, vUv + vec2(x, y) * uTexel).rgb; }
  void main() {
    vec3 sum = tap(0.0, 0.0) * 4.0
      + (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0
      + tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
    gl_FragColor = vec4(sum / 16.0, 1.0);
  }
`;

/**
 * Light that spills around bright things, as in an eye or a lens. The picture
 * is shrunk step by step and added back up (Jimenez, SIGGRAPH 2014), without a
 * brightness threshold: what's bright enough to matter shows by itself.
 */
export class Bloom {
  private readonly targets: THREE.WebGLRenderTarget[] = [];
  private readonly down = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: downShader,
    uniforms: { tSource: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: true } },
    depthTest: false,
    depthWrite: false,
  });
  private readonly up = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: upShader,
    uniforms: { tSource: { value: null }, uTexel: { value: new THREE.Vector2() } },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  private readonly quad = new FullScreenQuad();

  constructor() {
    for (let i = 0; i < LEVELS; i++) {
      this.targets.push(new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
    }
  }

  /** The blurred picture: the sum of all levels, so divide by `LEVELS`. */
  get texture(): THREE.Texture {
    return this.targets[0].texture;
  }

  static readonly levels = LEVELS;

  setSize(width: number, height: number): void {
    this.targets.forEach((t, i) => t.setSize(Math.max(1, width >> (i + 1)), Math.max(1, height >> (i + 1))));
  }

  /** Expects `renderer.autoClear` to be off. */
  render(renderer: THREE.WebGLRenderer, source: THREE.WebGLRenderTarget): void {
    let from = source;
    this.quad.material = this.down;
    this.targets.forEach((to, i) => {
      this.down.uniforms.uFirst.value = i === 0;
      this.draw(renderer, this.down, from, to);
      from = to;
    });
    this.quad.material = this.up;
    for (let i = LEVELS - 1; i > 0; i--) this.draw(renderer, this.up, this.targets[i], this.targets[i - 1]);
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget) {
    material.uniforms.tSource.value = from.texture;
    material.uniforms.uTexel.value.set(1 / from.width, 1 / from.height);
    renderer.setRenderTarget(to);
    this.quad.render(renderer);
  }

  dispose(): void {
    for (const t of this.targets) t.dispose();
    this.down.dispose();
    this.up.dispose();
    this.quad.dispose();
  }
}
