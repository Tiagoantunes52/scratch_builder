/** The parts of N8AO (CC0, github.com/N8python/n8ao) the game uses; it ships without types. */
declare module 'n8ao' {
  import type { Camera, Color, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';

  export class N8AOPass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    configuration: {
      aoRadius: number;
      distanceFalloff: number;
      intensity: number;
      color: Color;
      halfRes: boolean;
      gammaCorrection: boolean;
      autoRenderBeauty: boolean;
      transparencyAware: boolean;
    };
    /** Where the pass reads the scene's colour and depth from. */
    beautyRenderTarget: WebGLRenderTarget;
    setDisplayMode(mode: 'Combined' | 'AO'): void;
    setQualityMode(mode: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra'): void;
    setSize(width: number, height: number): void;
    render(renderer: WebGLRenderer, writeBuffer: WebGLRenderTarget, readBuffer: WebGLRenderTarget | null, deltaTime: number): void;
    dispose(): void;
  }
}
