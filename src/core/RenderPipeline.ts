import { N8AOPass } from 'n8ao';
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { Bloom } from './Bloom';
import type { QualitySettings } from './graphics';
import { directShare } from '../world/groundLight';
import { OVERLAY_LAYER } from './layers';
import { PlanarReflection } from './PlanarReflection';
import { mirror, sceneTextures } from './sceneTextures';
import { ResolutionGovernor } from './ResolutionGovernor';

export interface FrameStats {
  /** CPU time spent issuing draw commands. */
  submitMs: number;
  /** Submission plus waiting for the GPU to finish; only when `measureGpu` is on. */
  renderMs: number;
  /** Whole frame, shadow maps and post-processing included. */
  drawCalls: number;
  triangles: number;
}

/** How far apart surfaces still shade each other, in metres: the foot of a tree, the underside of a hut. */
const AO_RADIUS = 1.6;
const AO_INTENSITY = 2.4;
/** Share of the picture that is spilled light. */
const BLOOM = 0.045;

const screenVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

/** Multiplies the solid scene by its ambient occlusion, except where the sun lights it (see groundLight.ts). */
const occlusionFragment = /* glsl */ `
  uniform sampler2D tOcclusion;
  varying vec2 vUv;
  void main() {
    vec4 ao = texture2D(tOcclusion, vUv);
    gl_FragColor = vec4(mix(ao.rgb, vec3(1.0), clamp(ao.a, 0.0, 1.0)), 1.0);
  }
`;

const finalFragment = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform float uBloom;
  varying vec2 vUv;
  void main() {
    vec3 col = texture2D(tScene, vUv).rgb;
    if (uBloom > 0.0) col = mix(col, texture2D(tBloom, vUv).rgb / ${Bloom.levels.toFixed(1)}, uBloom);
    // The palette was mixed for a film curve that greys colours; this one doesn't.
    col = max(mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 0.88), 0.0);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    // A grain too fine to see, against bands in the sky.
    float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    gl_FragColor.rgb += (n - 0.5) / 255.0;
  }
`;

/**
 * Draws the scene into a linear HDR buffer, then tone maps it once at the end:
 *
 *   1. everything solid, with its depth
 *   2. ambient occlusion, worked out from that depth
 *   3. see-through things (OVERLAY_LAYER), over the darkened solid scene
 *   4. bloom, tone mapping
 *
 * Materials must not tone map themselves: with one shared step, fog, sky and
 * transparent water all blend as light does, and distant fog matches the sky.
 * (three.js skips `tonemapping_fragment` and `colorspace_fragment` by itself
 * when it draws into a buffer, so custom shaders can keep those includes.)
 */
export class RenderPipeline {
  /** Wait for the GPU every frame so `stats.renderMs` is the true cost. Benchmarks only. */
  measureGpu = false;
  readonly stats: FrameStats = { submitMs: 0, renderMs: 0, drawCalls: 0, triangles: 0 };

  private readonly hdr: THREE.WebGLRenderTarget;
  /** Ambient occlusion in RGB; in A, the share of each pixel's light that comes straight from the sun. */
  private readonly occlusion: THREE.WebGLRenderTarget;
  private readonly ao: N8AOPass;
  private readonly occlusionMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly bloom = new Bloom();
  private readonly reflection = new PlanarReflection();
  private readonly final: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly size = new THREE.Vector2(1, 1);
  private readonly pixel = new Uint8Array(4);
  private readonly governor = new ResolutionGovernor();
  private quality?: QualitySettings;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
  ) {
    // Count the whole frame: by default every draw into a buffer would reset the counters.
    renderer.info.autoReset = false;
    this.hdr = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType) });
    this.occlusion = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });

    this.ao = new N8AOPass(scene, camera, 1, 1);
    Object.assign(this.ao.configuration, { aoRadius: AO_RADIUS, intensity: AO_INTENSITY, gammaCorrection: false, autoRenderBeauty: false, transparencyAware: false });
    this.ao.setDisplayMode('AO');
    // It only reads the scene's colour and depth: give it ours.
    this.ao.beautyRenderTarget.dispose();
    this.ao.beautyRenderTarget = this.hdr;

    // Drawn first in the second pass, so it darkens the solid scene but not the water.
    this.occlusionMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: screenVertex,
        fragmentShader: occlusionFragment,
        uniforms: { tOcclusion: { value: this.occlusion.texture } },
        blending: THREE.CustomBlending,
        blendSrc: THREE.ZeroFactor,
        blendDst: THREE.SrcColorFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.occlusionMesh.name = 'ambient-occlusion';
    this.occlusionMesh.frustumCulled = false;
    this.occlusionMesh.renderOrder = -1000;
    this.occlusionMesh.layers.set(OVERLAY_LAYER);
    scene.add(this.occlusionMesh);

    this.final = new THREE.ShaderMaterial({
      vertexShader: screenVertex,
      fragmentShader: finalFragment,
      uniforms: { tScene: { value: this.hdr.texture }, tBloom: { value: this.bloom.texture }, uBloom: { value: BLOOM } },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.final);
    sceneTextures.uSceneColor.value = this.hdr.texture;
    sceneTextures.uSceneDepth.value = this.hdr.depthTexture;
    sceneTextures.uReflection.value = this.reflection.target.texture;
    sceneTextures.uReflMatrix.value = this.reflection.textureMatrix;
  }

  applyQuality(q: QualitySettings): void {
    this.quality = q;
    this.governor.reset();
    if (this.hdr.samples !== q.msaaSamples) {
      this.hdr.samples = q.msaaSamples;
      this.hdr.dispose(); // reallocated with the new sample count on next use
    }
    this.occlusionMesh.visible = q.ambientOcclusion !== 'off';
    if (q.ambientOcclusion !== 'off') {
      this.ao.configuration.halfRes = q.ambientOcclusion === 'half';
      this.ao.setQualityMode(q.ambientOcclusion === 'half' ? 'Low' : 'Medium');
    }
    this.final.uniforms.uBloom.value = q.bloom ? BLOOM : 0;
    this.applyResolution();
  }

  /** Call once per displayed frame with the real time since the last one. */
  adapt(intervalMs: number): void {
    // Benchmarks must compare like with like.
    if (!this.quality?.adaptive || this.measureGpu) return;
    if (this.governor.frame(intervalMs)) this.applyResolution();
  }

  private applyResolution(): void {
    const q = this.quality!;
    const ratio = Math.min(window.devicePixelRatio, q.maxPixelRatio) * q.renderScale * this.governor.scale;
    this.renderer.setPixelRatio(ratio);
    this.resizeBuffers();
  }

  private resizeBuffers(): void {
    const { x, y } = this.renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, x);
    const h = Math.max(1, y);
    this.ao.setSize(w, h); // also resizes the HDR buffer it reads
    this.hdr.setSize(w, h);
    this.occlusion.setSize(w, h);
    this.bloom.setSize(w, h);
    this.reflection.setSize(w, h);
    sceneTextures.uResolution.value.set(w, h);
  }

  setSize(width: number, height: number): void {
    this.renderer.setSize(width, height);
    this.resizeBuffers();
  }

  render(dt: number): void {
    const { info } = this.renderer;
    info.reset();
    const start = performance.now();
    this.draw(dt);
    this.stats.submitMs = performance.now() - start;
    if (this.measureGpu) {
      // Reading a pixel back can't finish before everything drawn so far has.
      // Unlike GPU timer queries, this works in every browser.
      const gl = this.renderer.getContext();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel);
      this.stats.renderMs = performance.now() - start;
    }
    this.stats.drawCalls = info.render.calls;
    this.stats.triangles = info.render.triangles;
  }

  private draw(dt: number): void {
    const { renderer, scene, camera } = this;
    const q = this.quality;
    const { mask } = camera.layers;
    const reflect = !!q?.reflections && mirror.active && camera instanceof THREE.PerspectiveCamera;
    sceneTextures.uReflect.value = reflect ? 1 : 0;
    if (reflect) {
      directShare.value = false;
      this.reflection.render(renderer, scene, camera, mirror.level);
      directShare.value = true;
    }
    if (camera instanceof THREE.PerspectiveCamera) sceneTextures.uNearFar.value.set(camera.near, camera.far);
    renderer.setRenderTarget(this.hdr);
    renderer.render(scene, camera);
    if (q && q.ambientOcclusion !== 'off') this.ao.render(renderer, this.occlusion, null, dt);

    // The second pass keeps what the first one drew, including its depth. (three.js
    // only throws away a multisampled buffer after resolving it on Quest headsets.)
    renderer.autoClear = false;
    const updatesMatrices = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    camera.layers.set(OVERLAY_LAYER);
    this.hdr.resolveDepthBuffer = false;
    renderer.setRenderTarget(this.hdr);
    renderer.render(scene, camera);
    this.hdr.resolveDepthBuffer = true;
    camera.layers.mask = mask;
    scene.matrixWorldAutoUpdate = updatesMatrices;

    if (q?.bloom) this.bloom.render(renderer, this.hdr);
    renderer.setRenderTarget(null);
    this.quad.render(renderer);
    renderer.autoClear = true;
  }

  dispose(): void {
    this.scene.remove(this.occlusionMesh);
    this.occlusionMesh.geometry.dispose();
    this.occlusionMesh.material.dispose();
    this.ao.dispose();
    this.hdr.depthTexture?.dispose();
    this.hdr.dispose();
    this.occlusion.dispose();
    this.bloom.dispose();
    this.reflection.dispose();
    this.final.dispose();
    this.quad.dispose();
  }
}
