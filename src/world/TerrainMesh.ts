import * as THREE from 'three';
import { smoothstep } from '../core/math';
import { BIOMES, type HeightField } from './HeightField';
import { applyGroundLight } from './groundLight';
import { sharedUniforms } from './materials';

export interface TerrainUniforms {
  uWaterLevel: { value: number };
  uDaylight: { value: number };
}

/** A tiling photo texture (colour + normal map) laid over the palette colours. */
export interface TerrainLayer {
  map: THREE.Texture;
  normal: THREE.Texture;
  /** Average colour of `map`, so the photo adds detail but keeps our palette. */
  average: THREE.Color;
}

/**
 * Optional photo textures. Each one that is present switches on its layer:
 *   sand + seabed – beach and lagoon floor
 *   grass         – grassland
 *   soil          – jungle floor
 *   bank          – mud and moss around the pond
 *   rock          – rocky highlands and steep slopes (projected from the
 *                   sides on cliffs, so strata stay horizontal)
 */
export interface TerrainTextures {
  sand?: TerrainLayer;
  seabed?: TerrainLayer;
  grass?: TerrainLayer;
  soil?: TerrainLayer;
  bank?: TerrainLayer;
  rock?: TerrainLayer;
}

export interface TerrainOptions {
  /** The freshwater pond: its banks get the `bank` layer. */
  pond?: { x: number; z: number; radius: number };
}

const C = (hex: string) => new THREE.Color(hex);
const PALETTE = {
  sand: C('#e9d4a8'),
  seabed: C('#ddcca5'),
  deep: C('#6f948f'),
  grassLush: C('#4a7d33'),
  grass: C('#79a64a'),
  grassDry: C('#b9a96a'),
  jungle: C('#4b7733'),
  jungleDark: C('#3d652c'),
  rock: C('#8e877e'),
  rockDark: C('#5a554e'),
};

function hash(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise in 0..1 with features about `size` metres across: patches of drier grass, darker rock. */
function patches(x: number, z: number, size: number): number {
  const fx = x / size;
  const fz = z / size;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const u = fx - ix;
  const v = fz - iz;
  const su = u * u * (3 - 2 * u);
  const sv = v * v * (3 - 2 * v);
  const a = hash(ix, iz) + (hash(ix + 1, iz) - hash(ix, iz)) * su;
  const b = hash(ix, iz + 1) + (hash(ix + 1, iz + 1) - hash(ix, iz + 1)) * su;
  return a + (b - a) * sv;
}

export function buildTerrainMesh(
  hf: HeightField,
  textures: TerrainTextures | null = null,
  options: TerrainOptions = {},
): { mesh: THREE.Mesh; uniforms: TerrainUniforms } {
  const n = hf.verts;
  const positions = new Float32Array(n * n * 3);
  let colors = new Float32Array(n * n * 3);
  // How much each photo layer covers each vertex: sand, rock, soil, grass.
  let layers = new Float32Array(n * n * 4);
  // Muddy banks: the pond bowl and a few metres around it (already smooth, no blur needed).
  const bank = new Float32Array(n * n);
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
      // Two sizes of patches, so neither looks like a grid.
      const wide = patches(x + 300, z - 170, 34) * 0.65 + patches(x - 90, z + 40, 11) * 0.35;
      const slope = hf.slopeAt(x, z);
      const sand = biome === 'beach' || biome === 'shallows' || biome === 'deep' ? 1 : 0;
      const rock = Math.max(biome === 'rock' ? 1 : 0, h > 2 ? smoothstep(0.75, 1.15, slope) : 0);
      const soil = biome === 'jungle' ? 1 - rock : 0;
      const grass = biome === 'grass' ? 1 - rock : 0;
      layers.set([sand, rock, soil, grass], i * 4);
      if (options.pond) {
        const d = Math.hypot(x - options.pond.x, z - options.pond.z);
        bank[i] = 1 - smoothstep(options.pond.radius + 1.0, options.pond.radius + 3.6, d);
      }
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
        case 'grass': {
          // Lusher in the hollows, drier on bumps and in sandy soil near the beach.
          const dry = smoothstep(0.3, 0.75, wide + slope * 0.4 - smoothstep(2, 9, h) * 0.25 + 0.08);
          c.copy(PALETTE.grassLush).lerp(PALETTE.grass, smoothstep(0, 0.45, dry)).lerp(PALETTE.grassDry, smoothstep(0.5, 1, dry));
          break;
        }
        case 'jungle':
          c.copy(PALETTE.jungle).lerp(PALETTE.jungleDark, wide * 0.7 + r * 0.3);
          break;
        case 'rock':
          c.copy(PALETTE.rock).lerp(PALETTE.rockDark, wide * 0.75 + r * 0.25);
          break;
      }
      if (h > 2) c.lerp(PALETTE.rockDark, smoothstep(0.7, 1.2, slope) * 0.8);
      c.multiplyScalar(0.95 + r * 0.1);
      colors.set([c.r, c.g, c.b], i * 3);
    }
  }

  // Soften biome borders with a couple of box-blur passes. Reuse a pair of
  // buffers: allocating a full terrain-sized array for every pass creates
  // avoidable garbage during island generation.
  let colorScratch = new Float32Array(colors.length);
  for (let pass = 0; pass < 2; pass++) {
    const out = colorScratch;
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
    colorScratch = colors;
    colors = out;
  }

  let layerScratch = new Float32Array(layers.length);
  for (let pass = 0; pass < 3; pass++) {
    const out = layerScratch;
    // Accumulated into below, and from pass 2 on it holds an older pass's result.
    out.fill(0);
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        let k = 0;
        const o = (iz * n + ix) * 4;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const jx = ix + dx;
            const jz = iz + dz;
            if (jx < 0 || jz < 0 || jx >= n || jz >= n) continue;
            const j = (jz * n + jx) * 4;
            for (let c = 0; c < 4; c++) out[o + c] += layers[j + c];
            k++;
          }
        }
        for (let c = 0; c < 4; c++) out[o + c] /= k;
      }
    }
    layerScratch = layers;
    layers = out;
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
  geo.setAttribute('aLayers', new THREE.BufferAttribute(layers, 4));
  geo.setAttribute('aBank', new THREE.BufferAttribute(bank, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const uniforms: TerrainUniforms = { uWaterLevel: { value: 0 }, uDaylight: { value: 1 } };
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const t = textures ?? {};
  const sandOn = !!(t.sand && t.seabed);
  const defines: Record<string, string> = {};
  if (sandOn) defines.USE_SAND_TEX = '';
  if (t.grass) defines.USE_GRASS_TEX = '';
  if (t.soil) defines.USE_SOIL_TEX = '';
  if (t.bank) defines.USE_BANK_TEX = '';
  if (t.rock) defines.USE_ROCK_TEX = '';
  mat.customProgramCacheKey = () => `terrain|${Object.keys(defines).join(',')}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWaterLevel = uniforms.uWaterLevel;
    shader.uniforms.uDaylight = uniforms.uDaylight;
    const layerUniforms = (prefix: string, l: TerrainLayer | undefined) => {
      if (!l) return;
      shader.uniforms[`u${prefix}Map`] = { value: l.map };
      shader.uniforms[`u${prefix}Normal`] = { value: l.normal };
      shader.uniforms[`u${prefix}Avg`] = { value: l.average };
    };
    if (sandOn) {
      layerUniforms('Sand', t.sand);
      layerUniforms('Seabed', t.seabed);
    }
    layerUniforms('Grass', t.grass);
    layerUniforms('Soil', t.soil);
    layerUniforms('Bank', t.bank);
    layerUniforms('Rock', t.rock);
    shader.defines = { ...shader.defines, ...defines };
    applyGroundLight(shader, true);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerrainWorld;\nvarying vec3 vTerrainNormalW;\nattribute vec4 aLayers;\nvarying vec4 vLayers;\nattribute float aBank;\nvarying float vBank;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvTerrainNormalW = normalize(mat3(modelMatrix) * objectNormal);\nvLayers = aLayers;\nvBank = aBank;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrainWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerrainWorld;
        varying vec3 vTerrainNormalW;
        varying vec4 vLayers; // sand, rock, soil, grass
        varying float vBank;
        #ifdef USE_SAND_TEX
          uniform sampler2D uSandMap;
          uniform sampler2D uSandNormal;
          uniform vec3 uSandAvg;
          uniform sampler2D uSeabedMap;
          uniform sampler2D uSeabedNormal;
          uniform vec3 uSeabedAvg;
        #endif
        #ifdef USE_GRASS_TEX
          uniform sampler2D uGrassMap;
          uniform sampler2D uGrassNormal;
          uniform vec3 uGrassAvg;
        #endif
        #ifdef USE_SOIL_TEX
          uniform sampler2D uSoilMap;
          uniform sampler2D uSoilNormal;
          uniform vec3 uSoilAvg;
        #endif
        #ifdef USE_BANK_TEX
          uniform sampler2D uBankMap;
          uniform sampler2D uBankNormal;
          uniform vec3 uBankAvg;
        #endif
        #ifdef USE_ROCK_TEX
          uniform sampler2D uRockMap;
          uniform sampler2D uRockNormal;
          uniform vec3 uRockAvg;
        #endif
        uniform float uTime;
        uniform float uWaterLevel;
        uniform float uDaylight;
        // Tangent-space normal tn, for a texture whose u and v run along the
        // world axes uAxis and vAxis, turned into a world normal around n.
        vec3 terrainPerturb(vec3 n, vec3 uAxis, vec3 vAxis, vec3 tn) {
          vec3 t = uAxis - n * dot(n, uAxis);
          t *= inversesqrt(max(dot(t, t), 1e-6));
          vec3 b = vAxis - n * dot(n, vAxis) - t * dot(t, vAxis);
          b *= inversesqrt(max(dot(b, b), 1e-6));
          return t * tn.x + b * tn.y + n * tn.z;
        }
        vec3 terrainNormalSample(sampler2D map, vec2 uv) {
          return texture2D(map, uv).xyz * 2.0 - 1.0;
        }
        // Sunlight focused by ripples: thin bright threads around dark cells.
        // Tiles every 2π units.
        float caustics(vec2 uv, float t) {
          vec2 p = mod(uv, 6.28318530718) - 250.0;
          vec2 q = p;
          float c = 1.0;
          for (int i = 0; i < 4; i++) {
            float ti = t * (1.0 - 3.5 / float(i + 1));
            q = p + vec2(cos(ti - q.x) + sin(ti + q.y), sin(ti - q.y) + cos(ti + q.x));
            c += 1.0 / length(vec2(p.x / (sin(q.x + ti) / 0.005), p.y / (cos(q.y + ti) / 0.005)));
          }
          return clamp(pow(abs(1.17 - pow(c / 4.0, 1.4)), 8.0), 0.0, 1.0);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 terrainN = normalize(vTerrainNormalW);
        #ifdef USE_SAND_TEX
          // Photo sand as detail on top of the palette colour. Two scales,
          // one rotated, hide the tiling. Lower ground uses the lagoon-floor scan.
          vec2 sandUv = vTerrainWorld.xz * 0.5;
          vec2 sandUv2 = mat2(0.8, -0.6, 0.6, 0.8) * vTerrainWorld.xz * 0.17 + 0.37;
          vec2 bedUv = vTerrainWorld.xz * 0.11;
          float bedW = smoothstep(0.75, -0.35, vTerrainWorld.y);
          if (vLayers.x > 0.01) {
            vec3 dry = mix(texture2D(uSandMap, sandUv).rgb, texture2D(uSandMap, sandUv2).rgb, 0.4) / uSandAvg;
            vec3 bed = texture2D(uSeabedMap, bedUv).rgb / uSeabedAvg;
            vec3 detail = clamp(mix(dry, bed, bedW), 0.0, 2.0);
            diffuseColor.rgb *= mix(vec3(1.0), detail, vLayers.x);
          }
        #endif
        #ifdef USE_GRASS_TEX
          // Leafy grass (2 m scan) as detail on the palette green, with a
          // little of its own leaf-litter colour. Two scales hide the tiling.
          vec2 grassUv = vTerrainWorld.xz * 0.5;
          vec2 grassUv2 = mat2(0.8, 0.6, -0.6, 0.8) * vTerrainWorld.xz * 0.13 + 0.21;
          if (vLayers.w > 0.01) {
            vec3 grass = mix(texture2D(uGrassMap, grassUv).rgb, texture2D(uGrassMap, grassUv2).rgb, 0.4);
            vec3 detail = clamp(grass / uGrassAvg, 0.0, 2.0);
            float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / dot(uGrassAvg, vec3(0.2126, 0.7152, 0.0722));
            vec3 grassColor = mix(diffuseColor.rgb * detail, grass * lum, 0.2);
            diffuseColor.rgb = mix(diffuseColor.rgb, grassColor, vLayers.w);
          }
        #endif
        #ifdef USE_SOIL_TEX
          // Leaf litter (2.3 m scan): same two-scale trick. It keeps some
          // of its own earthy colour, so the jungle floor reads as soil.
          vec2 soilUv = vTerrainWorld.xz * 0.45;
          vec2 soilUv2 = mat2(0.6, -0.8, 0.8, 0.6) * vTerrainWorld.xz * 0.17 + 0.61;
          if (vLayers.z > 0.01) {
            vec3 soil = mix(texture2D(uSoilMap, soilUv).rgb, texture2D(uSoilMap, soilUv2).rgb, 0.45);
            vec3 detail = clamp(soil / uSoilAvg, 0.0, 2.2);
            float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / dot(uSoilAvg, vec3(0.2126, 0.7152, 0.0722));
            vec3 soilColor = mix(diffuseColor.rgb * detail, soil * lum, 0.45);
            diffuseColor.rgb = mix(diffuseColor.rgb, soilColor, vLayers.z);
          }
        #endif
        #ifdef USE_BANK_TEX
          // Mud and moss (≈1.8 m tile) around the pond, mostly in its own colour.
          vec2 bankUv = vTerrainWorld.xz * 0.55;
          if (vBank > 0.01) {
            vec3 bank = texture2D(uBankMap, bankUv).rgb;
            float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / dot(uBankAvg, vec3(0.2126, 0.7152, 0.0722));
            vec3 bankColor = mix(diffuseColor.rgb * clamp(bank / uBankAvg, 0.0, 2.0), bank * lum * 0.85, 0.75);
            diffuseColor.rgb = mix(diffuseColor.rgb, bankColor, vBank);
          }
        #endif
        #ifdef USE_ROCK_TEX
          // Triplanar: project the rock from the side on cliffs (strata stay
          // horizontal) and from above on flatter ground.
          vec3 rockBlend = pow(abs(terrainN), vec3(4.0));
          rockBlend /= dot(rockBlend, vec3(1.0));
          vec3 rockP = vTerrainWorld * 0.2;
          vec2 rockUvX = rockP.zy;
          vec2 rockUvY = rockP.xz;
          vec2 rockUvZ = rockP.xy;
          if (vLayers.y > 0.01) {
            vec3 rock = texture2D(uRockMap, rockUvX).rgb * rockBlend.x
              + texture2D(uRockMap, rockUvY).rgb * rockBlend.y
              + texture2D(uRockMap, rockUvZ).rgb * rockBlend.z;
            // The same scan 2.8 times larger and shifted on top, so its repeats don't line up.
            vec3 rockP2 = vTerrainWorld * 0.071 + vec3(0.37, 0.11, 0.73);
            vec3 rock2 = texture2D(uRockMap, rockP2.zy).rgb * rockBlend.x
              + texture2D(uRockMap, rockP2.xz).rgb * rockBlend.y
              + texture2D(uRockMap, rockP2.xy).rgb * rockBlend.z;
            rock = mix(rock, rock2, 0.45);
            // The scan is red sandstone: take its light and dark, and only a hint of its rust,
            // so the volcanic peak stays grey.
            vec3 detail = rock / uRockAvg;
            detail = mix(vec3(dot(detail, vec3(0.2126, 0.7152, 0.0722))), detail, 0.35);
            detail = mix(vec3(1.0), clamp(detail, 0.0, 2.0), 0.85);
            vec3 rockColor = diffuseColor.rgb * detail;
            diffuseColor.rgb = mix(diffuseColor.rgb, rockColor, vLayers.y);
          }
        #endif
        float depthW = uWaterLevel - vTerrainWorld.y;
        // Wet sand just above the waterline follows the tide.
        float wet = 1.0 - smoothstep(-0.05, 0.35, -depthW);
        diffuseColor.rgb *= mix(1.0, 0.74, wet);
        if (depthW > 0.0) {
          float fade = smoothstep(0.02, 0.4, depthW) * (1.0 - smoothstep(2.0, 7.0, depthW));
          fade *= 1.0 - smoothstep(20.0, 90.0, length(cameraPosition - vTerrainWorld));
          if (fade > 0.0) {
            // Two sizes, one turned, so the tiling doesn't show.
            float c = caustics(vTerrainWorld.xz * 1.3, uTime * 0.55)
              + caustics(mat2(0.8, -0.6, 0.6, 0.8) * vTerrainWorld.xz * 0.83, uTime * 0.45);
            diffuseColor.rgb *= 1.0 + (c * 0.75 - 0.1) * fade * uDaylight;
          }
          // Seen from above, the water colours the seabed itself (Water.ts); from below, do it here.
          if (cameraPosition.y < uWaterLevel) diffuseColor.rgb *= exp(-vec3(0.62, 0.11, 0.085) * depthW);
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Wet sand at the waterline is shiny.
        roughnessFactor = mix(roughnessFactor, 0.35, wet * vLayers.x);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        // Each layer bends the normal in world space, then it is blended into
        // the view-space normal by that layer's coverage.
        #ifdef USE_SAND_TEX
          if (vLayers.x > 0.01) {
            vec3 tn = normalize(mix(terrainNormalSample(uSandNormal, sandUv), terrainNormalSample(uSeabedNormal, bedUv), bedW));
            vec3 pw = terrainPerturb(terrainN, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), tn);
            normal = normalize(mix(normal, normalize((viewMatrix * vec4(pw, 0.0)).xyz), vLayers.x));
          }
        #endif
        #ifdef USE_GRASS_TEX
          if (vLayers.w > 0.01) {
            vec3 pw = terrainPerturb(terrainN, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), terrainNormalSample(uGrassNormal, grassUv));
            normal = normalize(mix(normal, normalize((viewMatrix * vec4(pw, 0.0)).xyz), vLayers.w));
          }
        #endif
        #ifdef USE_SOIL_TEX
          if (vLayers.z > 0.01) {
            vec3 pw = terrainPerturb(terrainN, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), terrainNormalSample(uSoilNormal, soilUv));
            normal = normalize(mix(normal, normalize((viewMatrix * vec4(pw, 0.0)).xyz), vLayers.z));
          }
        #endif
        #ifdef USE_BANK_TEX
          if (vBank > 0.01) {
            vec3 pw = terrainPerturb(terrainN, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), terrainNormalSample(uBankNormal, bankUv));
            normal = normalize(mix(normal, normalize((viewMatrix * vec4(pw, 0.0)).xyz), vBank));
          }
        #endif
        #ifdef USE_ROCK_TEX
          if (vLayers.y > 0.01) {
            vec3 pw = rockBlend.x * terrainPerturb(terrainN, vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0), terrainNormalSample(uRockNormal, rockUvX))
              + rockBlend.y * terrainPerturb(terrainN, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), terrainNormalSample(uRockNormal, rockUvY))
              + rockBlend.z * terrainPerturb(terrainN, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), terrainNormalSample(uRockNormal, rockUvZ));
            normal = normalize(mix(normal, normalize((viewMatrix * vec4(normalize(pw), 0.0)).xyz), vLayers.y));
          }
        #endif`,
      );
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return { mesh, uniforms };
}
