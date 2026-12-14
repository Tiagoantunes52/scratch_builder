import * as THREE from 'three';
import { smoothstep } from '../core/math';
import { BIOMES, type HeightField } from './HeightField';
import { sharedUniforms } from './materials';

export interface TerrainUniforms {
  uWaterLevel: { value: number };
  uDaylight: { value: number };
}

/** Optional photo textures for sandy ground (beach and lagoon floor). */
export interface TerrainTextures {
  sand: THREE.Texture;
  sandNormal: THREE.Texture;
  /** Average colour of `sand`, so the photo adds detail but keeps our palette. */
  sandAverage: THREE.Color;
  seabed: THREE.Texture;
  seabedNormal: THREE.Texture;
  seabedAverage: THREE.Color;
}

const C = (hex: string) => new THREE.Color(hex);
const PALETTE = {
  sand: C('#e9d7a9'),
  seabed: C('#dccb9c'),
  deep: C('#6f948f'),
  grass: C('#79a64a'),
  grassDry: C('#a3b75c'),
  jungle: C('#4b7733'),
  jungleDark: C('#3d652c'),
  rock: C('#8e877e'),
  rockDark: C('#6c675f'),
};

function hash(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function buildTerrainMesh(hf: HeightField, textures: TerrainTextures | null = null): { mesh: THREE.Mesh; uniforms: TerrainUniforms } {
  const n = hf.verts;
  const positions = new Float32Array(n * n * 3);
  let colors = new Float32Array(n * n * 3);
  // How "sandy" each vertex is (beach, lagoon floor): where photo textures apply.
  let sand = new Float32Array(n * n);
  const c = new THREE.Color();

  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = hf.index(ix, iz);
      const x = hf.vertexX(ix);
      const z = hf.vertexZ(iz);
      const h = hf.heights[i];
      positions.set([x, h, z], i * 3);

      const biome = BIOMES[hf.biomes[i]];
      const r = hash(ix, iz);
      sand[i] = biome === 'beach' || biome === 'shallows' || biome === 'deep' ? 1 : 0;
      switch (biome) {
        case 'deep':
          c.copy(PALETTE.seabed).lerp(PALETTE.deep, smoothstep(-2, -11, h));
          break;
        case 'shallows':
          c.copy(PALETTE.seabed);
          break;
        case 'beach':
          c.copy(PALETTE.sand);
          break;
        case 'grass':
          c.copy(PALETTE.grass).lerp(PALETTE.grassDry, r * 0.6);
          break;
        case 'jungle':
          c.copy(PALETTE.jungle).lerp(PALETTE.jungleDark, r);
          break;
        case 'rock':
          c.copy(PALETTE.rock).lerp(PALETTE.rockDark, r);
          break;
      }
      if (h > 2) c.lerp(PALETTE.rockDark, smoothstep(0.7, 1.2, hf.slopeAt(x, z)) * 0.8);
      c.multiplyScalar(0.95 + r * 0.1);
      colors.set([c.r, c.g, c.b], i * 3);
    }
  }

  // Soften biome borders with a couple of box-blur passes.
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(colors.length);
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let k = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const jx = ix + dx;
            const jz = iz + dz;
            if (jx < 0 || jz < 0 || jx >= n || jz >= n) continue;
            const j = (jz * n + jx) * 3;
            r += colors[j];
            g += colors[j + 1];
            b += colors[j + 2];
            k++;
          }
        }
        const o = (iz * n + ix) * 3;
        out[o] = r / k;
        out[o + 1] = g / k;
        out[o + 2] = b / k;
      }
    }
    colors = out;
  }

  for (let pass = 0; pass < 3; pass++) {
    const out = new Float32Array(sand.length);
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        let sum = 0;
        let k = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const jx = ix + dx;
            const jz = iz + dz;
            if (jx < 0 || jz < 0 || jx >= n || jz >= n) continue;
            sum += sand[jz * n + jx];
            k++;
          }
        }
        out[iz * n + ix] = sum / k;
      }
    }
    sand = out;
  }

  // Two triangles per cell, split along the (0,0)-(1,1) diagonal (see HeightField.heightAt).
  const indices = new Uint32Array(hf.res * hf.res * 6);
  let p = 0;
  for (let iz = 0; iz < hf.res; iz++) {
    for (let ix = 0; ix < hf.res; ix++) {
      const a = hf.index(ix, iz);
      const b = hf.index(ix, iz + 1);
      const cc = hf.index(ix + 1, iz + 1);
      const d = hf.index(ix + 1, iz);
      indices.set([a, b, cc, a, cc, d], p);
      p += 6;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aSand', new THREE.BufferAttribute(sand, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const uniforms: TerrainUniforms = { uWaterLevel: { value: 0 }, uDaylight: { value: 1 } };
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  mat.customProgramCacheKey = () => (textures ? 'terrain-textured' : 'terrain');
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWaterLevel = uniforms.uWaterLevel;
    shader.uniforms.uDaylight = uniforms.uDaylight;
    if (textures) {
      Object.assign(shader.uniforms, {
        uSandMap: { value: textures.sand },
        uSandNormal: { value: textures.sandNormal },
        uSandAvg: { value: textures.sandAverage },
        uSeabedMap: { value: textures.seabed },
        uSeabedNormal: { value: textures.seabedNormal },
        uSeabedAvg: { value: textures.seabedAverage },
      });
      shader.defines = { ...shader.defines, USE_SAND_TEX: '' };
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerrainWorld;\nvarying vec3 vTerrainNormalW;\nattribute float aSand;\nvarying float vSand;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvTerrainNormalW = normalize(mat3(modelMatrix) * objectNormal);\nvSand = aSand;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrainWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerrainWorld;
        varying vec3 vTerrainNormalW;
        varying float vSand;
        #ifdef USE_SAND_TEX
          uniform sampler2D uSandMap;
          uniform sampler2D uSandNormal;
          uniform vec3 uSandAvg;
          uniform sampler2D uSeabedMap;
          uniform sampler2D uSeabedNormal;
          uniform vec3 uSeabedAvg;
        #endif
        uniform float uTime;
        uniform float uWaterLevel;
        uniform float uDaylight;
        float causticNet(vec2 p, float t) {
          vec2 q = p;
          float v = 0.0;
          for (int i = 0; i < 3; i++) {
            q = vec2(q.x + sin(q.y * 1.7 + t) * 0.6, q.y + cos(q.x * 1.3 - t * 0.8) * 0.6);
            v += sin(q.x) * sin(q.y);
          }
          v = abs(v / 3.0);
          return pow(1.0 - v, 7.0);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        #ifdef USE_SAND_TEX
          // Photo sand as detail on top of the palette colour. Two scales,
          // one rotated, hide the tiling. Lower ground uses the lagoon-floor scan.
          vec2 sandUv = vTerrainWorld.xz * 0.5;
          vec2 sandUv2 = mat2(0.8, -0.6, 0.6, 0.8) * vTerrainWorld.xz * 0.17 + 0.37;
          vec2 bedUv = vTerrainWorld.xz * 0.11;
          float bedW = smoothstep(0.75, -0.35, vTerrainWorld.y);
          vec3 dry = mix(texture2D(uSandMap, sandUv).rgb, texture2D(uSandMap, sandUv2).rgb, 0.4) / uSandAvg;
          vec3 bed = texture2D(uSeabedMap, bedUv).rgb / uSeabedAvg;
          vec3 detail = clamp(mix(dry, bed, bedW), 0.0, 2.0);
          diffuseColor.rgb *= mix(vec3(1.0), detail, vSand);
        #endif
        float depthW = uWaterLevel - vTerrainWorld.y;
        // Wet sand just above the waterline follows the tide.
        float wet = 1.0 - smoothstep(-0.05, 0.35, -depthW);
        diffuseColor.rgb *= mix(1.0, 0.74, wet);
        if (depthW > 0.0) {
          float fade = smoothstep(0.02, 0.3, depthW) * (1.0 - smoothstep(1.8, 6.0, depthW));
          float c = causticNet(vTerrainWorld.xz * 1.1, uTime * 1.1) + causticNet(vTerrainWorld.xz * 0.7 + 3.1, uTime * 0.8) * 0.6;
          diffuseColor.rgb += c * 0.32 * fade * uDaylight;
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Wet sand at the waterline is shiny.
        roughnessFactor = mix(roughnessFactor, 0.35, wet * vSand);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        #ifdef USE_SAND_TEX
          if (vSand > 0.01) {
            vec3 nDry = texture2D(uSandNormal, sandUv).xyz * 2.0 - 1.0;
            vec3 nBed = texture2D(uSeabedNormal, bedUv).xyz * 2.0 - 1.0;
            vec3 tn = normalize(mix(nDry, nBed, bedW));
            // Planar mapping on x/z: tangent along +x, bitangent along +z.
            vec3 nw = normalize(vTerrainNormalW);
            vec3 tw = normalize(vec3(1.0, 0.0, 0.0) - nw * nw.x);
            vec3 bw = normalize(vec3(0.0, 0.0, 1.0) - nw * nw.z - tw * dot(vec3(0.0, 0.0, 1.0), tw));
            vec3 pw = normalize(tw * tn.x + bw * tn.y + nw * tn.z);
            vec3 pv = normalize((viewMatrix * vec4(pw, 0.0)).xyz);
            normal = normalize(mix(normal, pv, vSand));
          }
        #endif`,
      );
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return { mesh, uniforms };
}
