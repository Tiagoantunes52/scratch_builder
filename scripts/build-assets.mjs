/**
 * Asset pipeline: turns downloaded, film-quality assets into web-ready ones.
 *
 *   1. Unzip each download into assets-src/<name>/ (git-ignored).
 *   2. npm run assets
 *   3. Optimised files land in public/assets/, ready for the game to load.
 *
 * Models get level-of-detail versions (LOD0 near, LOD1 far) in one .glb that
 * shares textures; textures are resized and converted to WebP.
 * Models can come as glTF (Poly Haven, Megascans) or FBX (3ds Max exports).
 * Add new assets to the MODELS / TEXTURES lists below.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Document, getBounds, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { buildCharacter, CHARACTER } from './build-character.mjs';
import { crownVolume, shadePrim } from './crown-shade.mjs';

const SRC = process.env.ASSETS_SRC ?? 'assets-src';
const OUT = 'public/assets';

/**
 * lods: one entry per level of detail.
 *   foliage  – leaf meshes (material name matches `foliageMatch`): keep a
 *              share of the leaves as textured cards, scaled up to keep the
 *              canopy full.
 *   ratio    – target share of triangles for everything else, by part
 *              (keys match material or FBX part names; `default` otherwise).
 *   error    – how far simplification may move the surface (relative).
 *   tone – (on the model) sharp `modulate` options for its colour; also makes it matt.
 *   acrossSeams – (on the model) also simplify across texture seams, for scans with many of them.
 *
 * flatten   – the model is split over several nodes (e.g. crown and stem):
 *             bake their transforms and treat them as one model.
 * transform – a 4×4 matrix (column-major) applied to the whole model, e.g.
 *             rotateX(90, 0.01) for a file that is Z-up and in centimetres.
 * extract   – take named objects out of a bigger scene: { variant: 'Node name' }.
 *             Each becomes a variant standing at its own origin; the rest of
 *             the scene is dropped.
 * crown     – a plant: store how much its leaves shade each other (see
 *             crown-shade.mjs). `leaves` matches the leaf materials, `bend`
 *             turns their normals towards the light (0..1, more for small
 *             leaves), `density` scales how dark the inside gets.
 * patches   – scatter small plants over a spot and make them one model, so a
 *             dense floor takes few draw calls: { name: { plants, count,
 *             radius, scale } }. "plants" lists the node names of each plant.
 * keepAlpha – keep the source's alpha-tested materials (otherwise only
 *             `foliageMatch` materials are; the rest become opaque).
 *
 * fbx: the source is an FBX file with separate texture images.
 *   parts     – FBX mesh name (or name prefix) → [part, material]. Part names
 *               can key `ratio` above; several parts can share a material.
 *   materials – per material: `color` image, optional `opacity` image (else
 *               the colour image's own alpha), optional `normal` map,
 *               `cutout` for alpha-tested leaves, and `roughness`.
 *   ignore    – FBX mesh names to skip (e.g. the file's own LOD meshes).
 *   unitScale – to metres (3ds Max files are usually in centimetres).
 */
/**
 * Who made each asset and under which licence. Every asset below points to
 * one of these. The build writes them to assets.json (the game's Credits page
 * lists the ones in use) and generates public/assets/CREDITS.md.
 * `changes` is required for CC BY: say how the asset was modified.
 */
const POLY_HAVEN = { source: 'Poly Haven', licence: 'CC0' };
const CREDITS = {
  islandTree: { ...POLY_HAVEN, title: 'Island Tree 03', url: 'https://polyhaven.com/a/island_tree_03', usedFor: 'Hardwood trees, bark of building logs' },
  smallTree: { ...POLY_HAVEN, title: 'Tree Small 02', url: 'https://polyhaven.com/a/tree_small_02', usedFor: 'Hardwood trees, bark of building logs' },
  anthurium: { ...POLY_HAVEN, title: 'Anthurium Botany 01', url: 'https://polyhaven.com/a/anthurium_botany_01', usedFor: 'Jungle undergrowth' },
  fern: { ...POLY_HAVEN, title: 'Fern 02', url: 'https://polyhaven.com/a/fern_02', usedFor: 'Jungle ferns' },
  coastRocks: { ...POLY_HAVEN, title: 'Coast Rocks 03', url: 'https://polyhaven.com/a/coast_rocks_03', usedFor: 'Rocky patches along the shore' },
  calathea: { ...POLY_HAVEN, title: 'Calathea Orbifolia 01', url: 'https://polyhaven.com/a/calathea_orbifolia_01', usedFor: 'Jungle undergrowth' },
  pachira: { ...POLY_HAVEN, title: 'Pachira Aquatica 01', url: 'https://polyhaven.com/a/pachira_aquatica_01', usedFor: 'Jungle saplings' },
  seedlings: { ...POLY_HAVEN, title: 'Weed Plant 02', url: 'https://polyhaven.com/a/weed_plant_02', usedFor: 'Jungle undergrowth' },
  coconutPalm: {
    title: 'Coconut Palm (Cocos nucifera)',
    author: 'Peak and Tower',
    source: 'Flora library',
    licence: 'CC BY',
    usedFor: 'Palm trees',
    changes: 'Crown and stem merged, simplified into two levels of detail, leaf normals adjusted, textures resized and recompressed.',
  },
  fanPalm: {
    title: 'Plant Series – Palm Tree',
    author: 'Luigi Maria di Silvestre (UPWARD / Spazio Silvestre)',
    source: 'Sketchfab',
    url: 'https://sketchfab.com/3d-models/plant-series-palm-tree-e8c0ea53410947b0b7f20d33702f4098',
    licence: 'CC BY',
    usedFor: 'Palm trees (fan palms)',
    changes: 'Converted from FBX, trunk simplified and given a different bark texture, leaf normals adjusted, textures recompressed.',
  },
  fanPalmBark: { ...POLY_HAVEN, title: 'Palm Tree Bark', url: 'https://polyhaven.com/a/palm_tree_bark', usedFor: 'Trunks of the fan palms' },
  cordyline: {
    title: 'Cordyline indivisa',
    author: 'Katerina Bondarenko',
    source: 'Fab',
    url: 'https://www.fab.com/listings/8fbf9568-7167-417e-804c-f11ab8d85757',
    licence: 'CC BY',
    usedFor: 'Cabbage trees',
    changes: 'Converted from FBX, simplified into two levels of detail, leaf normals adjusted, textures resized and recompressed.',
  },
  sand: { title: 'Ground092A', source: 'ambientCG', url: 'https://ambientcg.com/view?id=Ground092A', licence: 'CC0', usedFor: 'Beach sand' },
  aerialBeach: { ...POLY_HAVEN, title: 'Aerial Beach 01', url: 'https://polyhaven.com/a/aerial_beach_01', usedFor: 'Wet sand and lagoon floor' },
  leafyGrass: { ...POLY_HAVEN, title: 'Leafy Grass', url: 'https://polyhaven.com/a/leafy_grass', usedFor: 'Grassland' },
  soil: { ...POLY_HAVEN, title: 'Forest Leaves 03', url: 'https://polyhaven.com/a/forest_leaves_03', usedFor: 'Jungle floor' },
  cliff: { ...POLY_HAVEN, title: 'Cliff Side', url: 'https://polyhaven.com/a/cliff_side', usedFor: 'Rocky highlands and cliffs' },
  quarry: { ...POLY_HAVEN, title: 'Quarry 02 (HDR)', url: 'https://polyhaven.com/a/quarry_02', usedFor: 'Daytime lighting' },
  boulder: { ...POLY_HAVEN, title: 'Boulder 01', url: 'https://polyhaven.com/a/boulder_01', usedFor: 'Flint outcrops' },
  rock: { ...POLY_HAVEN, title: 'Rock 07', url: 'https://polyhaven.com/a/rock_07', usedFor: 'Loose stones, campfire rings, and rocks at the pond, spring and tide pools' },
  pondScene: {
    title: 'Low Poly Tree Scene Free',
    author: 'Nicholas 3D',
    // Downloaded from Fab; the author's own Sketchfab page for the same model states the licence.
    source: 'Sketchfab',
    url: 'https://sketchfab.com/3d-models/low-poly-tree-scene-free-89daa5e21f0d4f08a59dba0d566e88bd',
    licence: 'CC BY',
    usedFor: 'Reeds, shrubs and muddy banks around the pond',
    changes: 'Grass tufts, two trees and the ground texture taken out of the scene; leaf normals adjusted, textures resized and recompressed.',
  },
};

/** Rotation about X (degrees) and a uniform scale, as a column-major 4×4 matrix. */
function rotateX(degrees, scale = 1) {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a) * scale;
  const s = Math.sin(a) * scale;
  return [scale, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}

/** a × b for column-major 4×4 matrices. */
function mat4Mul(a, b) {
  const out = new Array(16).fill(0);
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
  return out;
}

const CORDYLINE_ATLAS = {
  color: 'texturesfree/TexturesFREE/CordylineFREE_BaseColor.png',
  opacity: 'texturesfree/TexturesFREE/CordylineFREE_Opacity.png',
  normal: 'texturesfree/TexturesFREE/CordylineFREE_Normal.png',
};

const MODELS = [
  {
    name: 'island_tree',
    src: 'island_tree_03_4k.gltf/island_tree_03_4k.gltf',
    credit: CREDITS.islandTree,
    textureSize: 1024,
    foliageMatch: /leaves/i,
    crown: { leaves: /leaves/i, bend: 0.75 },
    // The scan includes a patch of sand under the roots; the game has its own ground.
    dropGround: { maxY: 0.12, minExtent: 0.8 },
    lods: [
      { foliage: { keep: 0.4, scale: 1.3 }, ratio: { default: 0.15, branches: 0.006 }, error: 0.02 },
      { foliage: { keep: 0.1, scale: 2.2 }, ratio: { default: 0.05, branches: 0.001 }, error: 0.04 },
      { foliage: { keep: 0.014, scale: 4.6 }, ratio: { default: 0.02, branches: 0.0005 }, error: 0.1 },
    ],
  },
  {
    // Poly Haven "Tree Small 02" (≈4.5 m): the jungle's second tree, same treatment.
    name: 'small_tree',
    src: 'tree_small_02_1k.gltf/tree_small_02_1k.gltf',
    credit: CREDITS.smallTree,
    textureSize: 1024,
    foliageMatch: /leaves/i,
    crown: { leaves: /leaves/i, bend: 0.75 },
    lods: [
      { foliage: { keep: 0.4, scale: 1.3 }, ratio: { default: 0.15, branches: 0.006 }, error: 0.02 },
      { foliage: { keep: 0.1, scale: 2.2 }, ratio: { default: 0.05, branches: 0.001 }, error: 0.04 },
      { foliage: { keep: 0.014, scale: 4.6 }, ratio: { default: 0.02, branches: 0.0005 }, error: 0.1 },
    ],
  },
  {
    // "Flora" coconut palm (Cocos nucifera, ≈12 m), split into crown and stem nodes.
    // The leaflet shapes are geometry (3,000 leaflet strips), so the crown is simplified, not carded.
    name: 'coconut_palm',
    src: 'flora_coconut_v1_0_2_gltf/cocos_nucifera_mature.gltf',
    credit: CREDITS.coconutPalm,
    textureSize: 1024,
    flatten: true,
    keepAlpha: true,
    crown: { leaves: /crown/i, bend: 0.3 },
    lods: [
      { ratio: { default: 0.03, stem: 0.3 }, error: 0.01 },
      // Any lower and the crown falls apart into loose leaflets.
      { ratio: { default: 0.016, stem: 0.06 }, error: 0.02 },
    ],
  },
  {
    // From "Low Poly Tree Scene Free" (a pond diorama): its two grass tufts, used as reeds.
    name: 'pond_grass',
    src: 'low_poly_tree_scene_free_gltf/scene.gltf',
    credit: CREDITS.pondScene,
    textureSize: 1024,
    keepAlpha: true,
    extract: { tuft_small: 'Grass_B_Low_Small_1', tuft_dense: 'Grass_B_Low_Dense_2' },
    lods: [{ ratio: { default: 1 }, error: 0 }],
  },
  {
    // The same scene's two small willow-like trees (the unplaced originals).
    name: 'pond_shrub',
    src: 'low_poly_tree_scene_free_gltf/scene.gltf',
    credit: CREDITS.pondScene,
    textureSize: 512, // small trees: 512 px is plenty
    keepAlpha: true,
    crown: { leaves: /leaves/i, bend: 0.65 },
    extract: { shrub_a: 'Bark.001_2669', shrub_b: 'Bark_2671' },
    lods: [
      { ratio: { default: 1, bark: 0.5 }, error: 0.004 },
      { ratio: { default: 0.3, bark: 0.1 }, error: 0.08 },
    ],
  },
  {
    // Poly Haven "Boulder 01" (1.3 × 1.8 × 1 m): the flint outcrops.
    name: 'boulder',
    // Its texture is cut into many small pieces, whose edges would stop simplification.
    acrossSeams: true,
    src: 'boulder_01_1k.gltf/boulder_01_1k.gltf',
    credit: CREDITS.boulder,
    // Brown in the scan; the island's rock is volcanic grey.
    tone: { saturation: 0.16, brightness: 1 },
    textureSize: 1024,
    lods: [
      { ratio: { default: 0.06 }, error: 0.01 },
      { ratio: { default: 0.01 }, error: 0.04 },
    ],
  },
  {
    // Poly Haven "Rock 07" (32 cm, flat): loose stones, and rocks around the pond and tide pools.
    name: 'rock',
    src: 'rock_07_1k.gltf/rock_07_1k.gltf',
    credit: CREDITS.rock,
    tone: { saturation: 0.14, brightness: 1.7 },
    textureSize: 1024,
    // Turned to lie along x, and enlarged to 40 cm.
    transform: [0, 0, -1.25, 0, 0, 1.25, 0, 0, 1.25, 0, 0, 0, 0, 0, 0, 1],
    lods: [{ ratio: { default: 0.055 }, error: 0.01 }],
  },
  {
    // Poly Haven "Fern 02": four ferns (0.2–0.4 m). The frond shapes are geometry, so
    // simplification stops at a small error to keep their outlines.
    name: 'fern',
    src: 'fern_02_1k.gltf/fern_02_1k.gltf',
    credit: CREDITS.fern,
    textureSize: 1024,
    crown: { leaves: /fern/i, bend: 0.25 },
    variants: ['fern_02_a', 'fern_02_b', 'fern_02_c', 'fern_02_d'],
    lods: [
      { ratio: { default: 0.4 }, error: 0.004 },
      { ratio: { default: 0.1 }, error: 0.03 },
    ],
  },
  {
    // The same ferns in patches: the jungle floor.
    name: 'fern_patch',
    src: 'fern_02_1k.gltf/fern_02_1k.gltf',
    credit: CREDITS.fern,
    textureSize: 512,
    crown: { leaves: /fern/i, bend: 0.25 },
    patches: { fern_patch: { plants: [['fern_02_a'], ['fern_02_b'], ['fern_02_c'], ['fern_02_d']], count: 6, radius: 1.15, scale: [1.2, 2.1] } },
    lods: [
      { ratio: { default: 0.3 }, error: 0.008 },
      { ratio: { default: 0.07 }, error: 0.05 },
      { ratio: { default: 0.02 }, error: 0.15 },
    ],
  },
  {
    // Poly Haven "Calathea Orbifolia 01" (0.2–0.4 m): broad round leaves.
    name: 'calathea_patch',
    src: 'calathea_orbifolia_01_1k.gltf/calathea_orbifolia_01_1k.gltf',
    credit: CREDITS.calathea,
    textureSize: 512,
    crown: { leaves: /calathea/i, bend: 0.2 },
    patches: { calathea_patch: { plants: ['a', 'b', 'c', 'd', 'e'].map((v) => [`calathea_orbifolia_01_${v}`]), count: 8, radius: 1.1, scale: [1.5, 2.3] } },
    lods: [
      { ratio: { default: 0.1 }, error: 0.01 },
      { ratio: { default: 0.025 }, error: 0.05 },
      { ratio: { default: 0.008 }, error: 0.15 },
    ],
  },
  {
    // Poly Haven "Weed Plant 02" (≈0.2 m), enlarged: broad-leaved seedlings.
    name: 'seedling_patch',
    acrossSeams: true,
    src: 'weed_plant_02_1k.gltf/weed_plant_02_1k.gltf',
    credit: CREDITS.seedlings,
    textureSize: 512,
    crown: { leaves: /weed/i, bend: 0.2 },
    patches: { seedling_patch: { plants: ['a', 'b', 'c', 'd', 'e'].map((v) => [`weed_plant_02_${v}_LOD0`]), count: 14, radius: 1.3, scale: [2.4, 4.2] } },
    lods: [
      { ratio: { default: 0.07 }, error: 0.015 },
      { ratio: { default: 0.02 }, error: 0.06 },
      { ratio: { default: 0.006 }, error: 0.2 },
    ],
  },
  {
    // Poly Haven "Pachira Aquatica 01": young trees of the tropical wetlands, 0.7–1.9 m.
    name: 'sapling_patch',
    src: 'pachira_aquatica_01_1k.gltf/pachira_aquatica_01_1k.gltf',
    credit: CREDITS.pachira,
    textureSize: 1024,
    crown: { leaves: /leaves/i, bend: 0.45 },
    patches: {
      sapling_patch_a: { plants: ['d', 'c', 'b'].map((v) => [`pachira_aquatica_01_bark_${v}`, `pachira_aquatica_01_leaves_${v}`]), count: 4, radius: 0.95, scale: [1.1, 1.6] },
      sapling_patch_b: { plants: ['c', 'a', 'd'].map((v) => [`pachira_aquatica_01_bark_${v}`, `pachira_aquatica_01_leaves_${v}`]), count: 3, radius: 0.8, scale: [1.2, 1.9] },
    },
    lods: [
      { ratio: { default: 0.1, bark: 0.06 }, error: 0.012 },
      { ratio: { default: 0.025, bark: 0.015 }, error: 0.06 },
      { ratio: { default: 0.008, bark: 0.006 }, error: 0.2 },
    ],
  },
  {
    // Poly Haven "Coast Rocks 03": a 21 × 28 m stretch of rocky shore (813,000 triangles).
    name: 'coast_rocks',
    src: 'coast_rocks_03_1k.gltf/coast_rocks_03_1k.gltf',
    credit: CREDITS.coastRocks,
    textureSize: 1024,
    lods: [
      { ratio: { default: 0.03 }, error: 0.002 },
      { ratio: { default: 0.004 }, error: 0.01 },
    ],
  },
  {
    name: 'anthurium',
    src: 'anthurium_botany_01_4k.gltf/anthurium_botany_01_4k.gltf',
    credit: CREDITS.anthurium,
    textureSize: 1024,
    // Each node in the file is a separate plant; keep the three fullest.
    crown: { leaves: /anthurium/i, bend: 0.2 },
    variants: ['anthurium_botany_01_a', 'anthurium_botany_01_b', 'anthurium_botany_01_c'],
    lods: [{ ratio: { default: 0.09 }, error: 0.006 }],
  },
  {
    // "Cordyline indivisa" by Katerina Bondarenko (Fab): the cabbage tree.
    name: 'cordyline',
    src: 'cordylinefree.fbx',
    crown: { leaves: /leaves/i, bend: 0.45 },
    credit: CREDITS.cordyline,
    textureSize: 1024,
    fbx: {
      unitScale: 0.01,
      // Trunk, green leaves, and the skirt of dead leaves under the crown, all on one texture atlas.
      parts: { Bark: ['bark', 'bark'], Leaf: ['leaves', 'leaves'], Vine: ['skirt', 'leaves'] },
      materials: {
        bark: { ...CORDYLINE_ATLAS, roughness: 0.9 },
        leaves: { ...CORDYLINE_ATLAS, cutout: true, roughness: 0.7 },
      },
    },
    lods: [
      { ratio: { default: 0.5, bark: 0.6 }, error: 0.004 },
      { ratio: { default: 0.1, skirt: 0.06, bark: 0.12 }, error: 0.05 },
    ],
  },
  {
    // "Plant Series – Palm Tree" (FBX): a fan palm, already light (≈3,400 triangles).
    // Its own bark came from Textures.com, whose terms are stricter, so a CC0 one replaces it.
    name: 'fan_palm',
    src: 'free-game-ready-palm/source/Palm.fbx',
    crown: { leaves: /fronds/i, bend: 0.4 },
    credit: [CREDITS.fanPalm, CREDITS.fanPalmBark],
    textureSize: 1024,
    fbx: {
      // The file is ≈41 m tall in its own units; this makes an ≈8 m palm.
      unitScale: 0.002,
      parts: { PalmBark: ['bark', 'bark'], PalmLeaf: ['fronds', 'fronds'] },
      materials: {
        bark: {
          color: 'palm_tree_bark_1k/palm_tree_bark_diff_1k.jpg',
          normal: 'palm_tree_bark_1k/palm_tree_bark_nor_gl_1k.jpg',
          roughness: 0.85,
        },
        // The frond image carries its own alpha.
        fronds: { color: 'free-game-ready-palm/textures/PalmLeaf_BaseColor.png', cutout: true, roughness: 0.7 },
      },
    },
    lods: [
      // The trunk is a near-straight cylinder with many rings: most can go.
      { ratio: { default: 1, bark: 0.35 }, error: 0.004 },
      { ratio: { default: 0.15, bark: 0.08 }, error: 0.08 },
    ],
  },
];

/**
 * HDR environment (Poly Haven .hdr): lights and reflects the scene by day.
 * Downsampled, since lighting needs far less detail than a visible sky.
 */
const ENVIRONMENT = { name: 'environment', src: 'quarry_02_2k.hdr', width: 512, credit: CREDITS.quarry };

/**
 * Normal maps must be OpenGL-style (green = up), which is what Poly Haven and
 * Megascans downloads (including their "ue" packs) already are. For a
 * DirectX-style map, add `flipGreen: true`.
 */
const TEXTURES = [
  // ambientCG "Ground092A" (wind ripples): dry beach.
  { name: 'sand_color', credit: CREDITS.sand, src: 'Ground092A_2K-JPG/Ground092A_2K-JPG_Color.jpg', size: 2048 },
  { name: 'sand_normal', credit: CREDITS.sand, src: 'Ground092A_2K-JPG/Ground092A_2K-JPG_NormalGL.jpg', size: 2048 },
  // Poly Haven "Aerial Beach 01": wet sand and the lagoon floor.
  { name: 'seabed_color', credit: CREDITS.aerialBeach, src: 'aerial_beach_01_4k.gltf/textures/aerial_beach_01_diff_4k.jpg', size: 1024 },
  { name: 'seabed_normal', credit: CREDITS.aerialBeach, src: 'aerial_beach_01_4k.gltf/textures/aerial_beach_01_nor_gl_4k.jpg', size: 1024 },
  // Poly Haven "Cliff Side" (1.8 m scan, strata run left to right): rocky highlands and cliffs.
  { name: 'rock_color', credit: CREDITS.cliff, src: 'cliff_side_2k/cliff_side_diff_2k.jpg', size: 2048 },
  { name: 'rock_normal', credit: CREDITS.cliff, src: 'cliff_side_2k/cliff_side_nor_gl_2k.jpg', size: 1024 },
  // Poly Haven "Forest Leaves 03" (2.3 m scan of leaf litter): jungle floor.
  { name: 'soil_color', credit: CREDITS.soil, src: 'forest_leaves_03_2k/forest_leaves_03_diff_2k.jpg', size: 1024 },
  { name: 'soil_normal', credit: CREDITS.soil, src: 'forest_leaves_03_2k/forest_leaves_03_nor_gl_2k.jpg', size: 1024 },
  // Poly Haven "Leafy Grass" (2 m): grassland.
  { name: 'grass_color', credit: CREDITS.leafyGrass, src: 'leafy_grass_2k.gltf/textures/leafy_grass_diff_2k.jpg', size: 1024 },
  { name: 'grass_normal', credit: CREDITS.leafyGrass, src: 'leafy_grass_2k.gltf/textures/leafy_grass_nor_gl_2k.jpg', size: 1024 },
  // The pond scene's ground (mud and moss, ≈1.8 m per tile): the pond's banks.
  { name: 'bank_color', credit: CREDITS.pondScene, src: 'low_poly_tree_scene_free_gltf/textures/material_baseColor.png', size: 1024 },
  { name: 'bank_normal', credit: CREDITS.pondScene, src: 'low_poly_tree_scene_free_gltf/textures/material_normal.png', size: 1024 },
];

// ---------------------------------------------------------------------------

/** Written to public/assets/assets.json so the game knows what exists. */
const manifest = { models: {}, textures: {}, environment: null, credits: [] };

/** Record an asset's credit, or several (once per credit, in build order). */
function credit(credits) {
  for (const c of [credits ?? []].flat()) {
    if (!manifest.credits.some((x) => x.title === c.title)) manifest.credits.push({ ...c });
  }
}

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readPrim(prim) {
  const pos = prim.getAttribute('POSITION').getArray();
  const nor = prim.getAttribute('NORMAL')?.getArray() ?? null;
  const uv = prim.getAttribute('TEXCOORD_0')?.getArray() ?? null;
  const idx = prim.getIndices() ? Uint32Array.from(prim.getIndices().getArray()) : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
  return { pos: Float32Array.from(pos), nor: nor && Float32Array.from(nor), uv: uv && Float32Array.from(uv), idx };
}

/**
 * Leaves: keep a random share of them and replace each kept leaf (a small
 * cut-out mesh) with one textured quad covering its patch of the leaf atlas,
 * enlarged so the canopy stays full. The atlas gets an alpha channel so the
 * quad shows only the leaf.
 */
function leafCards(m, keep, scale, seed) {
  const n = m.pos.length / 3;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (let t = 0; t < m.idx.length; t += 3) {
    const a = find(m.idx[t]);
    for (let k = 1; k < 3; k++) {
      const b = find(m.idx[t + k]);
      if (a !== b) parent[b] = a;
    }
  }
  const groups = new Map();
  for (let v = 0; v < n; v++) {
    const r = find(v);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(v);
  }
  const rand = rng(seed);
  const pos = [];
  const nor = [];
  const uv = [];
  const idx = [];
  for (const verts of groups.values()) {
    if (rand() >= keep || verts.length < 3) continue;
    // Centroids.
    let pc = [0, 0, 0];
    let uc = [0, 0];
    let nc = [0, 0, 0];
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const v of verts) {
      for (let k = 0; k < 3; k++) {
        pc[k] += m.pos[v * 3 + k];
        nc[k] += m.nor ? m.nor[v * 3 + k] : 0;
      }
      const u = m.uv[v * 2];
      const w = m.uv[v * 2 + 1];
      uc[0] += u;
      uc[1] += w;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u);
      v0 = Math.min(v0, w); v1 = Math.max(v1, w);
    }
    pc = pc.map((x) => x / verts.length);
    uc = uc.map((x) => x / verts.length);
    // Least-squares affine map uv -> position: p - pc = A (uv - uc).
    let suu = 0, suv = 0, svv = 0;
    const pu = [0, 0, 0];
    const pv = [0, 0, 0];
    for (const v of verts) {
      const du = m.uv[v * 2] - uc[0];
      const dv = m.uv[v * 2 + 1] - uc[1];
      suu += du * du; suv += du * dv; svv += dv * dv;
      for (let k = 0; k < 3; k++) {
        const dp = m.pos[v * 3 + k] - pc[k];
        pu[k] += dp * du;
        pv[k] += dp * dv;
      }
    }
    const det = suu * svv - suv * suv;
    if (Math.abs(det) < 1e-14) continue;
    const i00 = svv / det, i01 = -suv / det, i11 = suu / det;
    const Au = pu.map((x, k) => x * i00 + pv[k] * i01);
    const Av = pu.map((x, k) => x * i01 + pv[k] * i11);
    const pad = 0.02;
    const du = (u1 - u0) * pad, dv = (v1 - v0) * pad;
    const corners = [
      [u0 - du, v0 - dv],
      [u1 + du, v0 - dv],
      [u1 + du, v1 + dv],
      [u0 - du, v1 + dv],
    ];
    const nl = Math.hypot(...nc) || 1;
    const base = pos.length / 3;
    for (const [u, w] of corners) {
      for (let k = 0; k < 3; k++) pos.push(pc[k] + scale * (Au[k] * (u - uc[0]) + Av[k] * (w - uc[1])));
      nor.push(nc[0] / nl, nc[1] / nl, nc[2] / nl);
      uv.push(u, w);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos: Float32Array.from(pos), nor: Float32Array.from(nor), uv: Float32Array.from(uv), idx: Uint32Array.from(idx) };
}

/** Remove flat pieces lying on the ground (scan bases), keep the plant. */
function dropGround(m, maxY, minExtent) {
  const n = m.pos.length / 3;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (let t = 0; t < m.idx.length; t += 3) {
    const a = find(m.idx[t]);
    for (let k = 1; k < 3; k++) {
      const b = find(m.idx[t + k]);
      if (a !== b) parent[b] = a;
    }
  }
  const box = new Map();
  for (let v = 0; v < n; v++) {
    const r = find(v);
    const b = box.get(r) ?? [Infinity, -Infinity, -Infinity, Infinity, -Infinity];
    b[0] = Math.min(b[0], m.pos[v * 3]);
    b[1] = Math.max(b[1], m.pos[v * 3]);
    b[2] = Math.max(b[2], m.pos[v * 3 + 1]);
    b[3] = Math.min(b[3], m.pos[v * 3 + 2]);
    b[4] = Math.max(b[4], m.pos[v * 3 + 2]);
    box.set(r, b);
  }
  const drop = (r) => {
    const b = box.get(r);
    return b[2] < maxY && Math.max(b[1] - b[0], b[4] - b[3]) > minExtent;
  };
  const idx = [];
  for (let t = 0; t < m.idx.length; t += 3) if (!drop(find(m.idx[t]))) idx.push(m.idx[t], m.idx[t + 1], m.idx[t + 2]);
  return { ...m, idx: Uint32Array.from(idx) };
}

/** Give the leaf atlas an alpha channel from its black background. */
async function addLeafAlpha(texture) {
  const img = sharp(Buffer.from(texture.getImage()));
  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rgba = Buffer.alloc(info.width * info.height * 4);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
    const lum = Math.max(data[i], data[i + 1], data[i + 2]);
    rgba[j] = data[i];
    rgba[j + 1] = data[i + 1];
    rgba[j + 2] = data[i + 2];
    rgba[j + 3] = Math.max(0, Math.min(255, (lum - 14) * 10));
  }
  const png = await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  texture.setImage(new Uint8Array(png)).setMimeType('image/png');
}

function simplify(m, ratio, error, acrossSeams) {
  if (ratio >= 1) return m;
  const target = Math.max(3, Math.floor((m.idx.length * ratio) / 3) * 3);
  const [idx] = MeshoptSimplifier.simplify(m.idx, m.pos, 3, target, error, acrossSeams ? ['Prune', 'Permissive'] : ['Prune']);
  return { ...m, idx };
}

/** Bake a node's world matrix (column-major 4×4) into a primitive's data. */
function transformPrim(m, e) {
  const pos = new Float32Array(m.pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z] = [m.pos[i], m.pos[i + 1], m.pos[i + 2]];
    pos[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    pos[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    pos[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  let nor = null;
  if (m.nor) {
    // Normals use the inverse transpose of the 3×3 part (cofactor matrix; scale doesn't matter, we renormalise).
    const [a, b, c, d, f, g, h, k, l] = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
    const n = [f * l - g * k, g * h - d * l, d * k - f * h, c * k - b * l, a * l - c * h, b * h - a * k, b * g - c * f, c * d - a * g, a * f - b * d];
    nor = new Float32Array(m.nor.length);
    for (let i = 0; i < nor.length; i += 3) {
      const [x, y, z] = [m.nor[i], m.nor[i + 1], m.nor[i + 2]];
      const nx = n[0] * x + n[1] * y + n[2] * z;
      const ny = n[3] * x + n[4] * y + n[5] * z;
      const nz = n[6] * x + n[7] * y + n[8] * z;
      const len = Math.hypot(nx, ny, nz) || 1;
      nor[i] = nx / len;
      nor[i + 1] = ny / len;
      nor[i + 2] = nz / len;
    }
  }
  return { ...m, pos, nor };
}

/** Node name → a place in the patch, as matrices: evenly spread, but at random angles and sizes. */
function scatter(patch, nodes, seed) {
  const rand = rng(seed);
  const parts = [];
  for (let i = 0; i < patch.count; i++) {
    const a = i * 2.39996 + rand() * 0.8;
    const d = patch.radius * Math.sqrt((i + 0.35) / patch.count);
    const turn = rand() * Math.PI * 2;
    const s = patch.scale[0] + (patch.scale[1] - patch.scale[0]) * rand();
    const [c, n] = [Math.cos(turn) * s, Math.sin(turn) * s];
    const place = [c, 0, -n, 0, 0, s, 0, 0, n, 0, c, 0, Math.cos(a) * d, 0, Math.sin(a) * d, 1];
    for (const name of patch.plants[i % patch.plants.length]) {
      const node = nodes.find((x) => x.getName() === name);
      if (!node) throw new Error(`no node called "${name}"`);
      // Plants stand side by side in the file; each one's own spot becomes the origin.
      const own = [...node.getWorldMatrix()];
      own[12] = own[13] = own[14] = 0;
      for (const prim of node.getMesh().listPrimitives()) parts.push({ prim, matrix: mat4Mul(place, own) });
    }
  }
  return parts;
}

/** One primitive per material. */
function mergeByMaterial(prims) {
  const groups = new Map();
  for (const p of prims) groups.set(p.material, [...(groups.get(p.material) ?? []), p.m]);
  const join = (list, key) => {
    const out = new Float32Array(list.reduce((n, m) => n + m[key].length, 0));
    let at = 0;
    for (const m of list) {
      out.set(m[key], at);
      at += m[key].length;
    }
    return out;
  };
  return [...groups].map(([material, list]) => {
    const idx = [];
    let base = 0;
    for (const m of list) {
      for (const v of m.idx) idx.push(v + base);
      base += m.pos.length / 3;
    }
    return { material, m: { pos: join(list, 'pos'), nor: join(list, 'nor'), uv: join(list, 'uv'), idx: Uint32Array.from(idx) } };
  });
}

/** Drop vertices no triangle uses any more. */
function compact(m) {
  const remap = new Int32Array(m.pos.length / 3).fill(-1);
  let next = 0;
  const idx = new Uint32Array(m.idx.length);
  for (let i = 0; i < m.idx.length; i++) {
    const v = m.idx[i];
    if (remap[v] < 0) remap[v] = next++;
    idx[i] = remap[v];
  }
  const take = (src, size) => {
    if (!src) return null;
    const out = new Float32Array(next * size);
    for (let v = 0; v < remap.length; v++) if (remap[v] >= 0) out.set(src.subarray(v * size, v * size + size), remap[v] * size);
    return out;
  };
  return { pos: take(m.pos, 3), nor: take(m.nor, 3), uv: take(m.uv, 2), shade: take(m.shade, 1), idx };
}

/**
 * FBX → glTF document with one node holding one primitive per part.
 * three.js's FBX loader runs in Node with a tiny DOM stub: it only touches
 * `document` to start loading the file's own textures, which we don't use
 * (3ds Max/V-Ray materials don't carry over); cfg.fbx names the images instead.
 */
async function readFbx(src, cfg) {
  globalThis.document ??= { createElementNS: () => ({ addEventListener() {}, removeEventListener() {}, style: {} }) };
  globalThis.self ??= globalThis;
  const THREE = await import('three');
  const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
  const bytes = readFileSync(src);
  const { log, warn } = console;
  console.log = console.warn = () => {}; // "map not supported" notes for the V-Ray maps
  let root;
  try {
    root = new FBXLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  } finally {
    Object.assign(console, { log, warn });
  }
  root.updateMatrixWorld(true);

  const f = cfg.fbx;
  const doc = new Document();
  const buffer = doc.createBuffer();
  // Images become textures once each, however many materials use them.
  const textures = new Map();
  const texture = async (key, name, make) => {
    if (!textures.has(key)) textures.set(key, doc.createTexture(name).setImage(new Uint8Array(await make())).setMimeType('image/png'));
    return textures.get(key);
  };
  // Alpha comes from `opacity` when given (so an atlas stays one texture even if
  // some of its materials are opaque), else from the image itself for cutouts.
  const colorTexture = (m, name) =>
    texture(`${m.color}|${m.opacity ?? (m.cutout ? 'own alpha' : 'opaque')}`, `${cfg.name}_${name}_color`, async () => {
      // Separate steps: sharp runs removeAlpha after joinChannel/resize, whatever the call order.
      const rgb = await sharp(join(SRC, m.color)).removeAlpha().png().toBuffer();
      if (!m.opacity) return m.cutout ? sharp(join(SRC, m.color)).ensureAlpha().png().toBuffer() : rgb;
      const meta = await sharp(rgb).metadata();
      const alpha = await sharp(join(SRC, m.opacity)).resize(meta.width, meta.height).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
      return sharp(rgb).joinChannel(alpha.data, { raw: alpha.info }).png().toBuffer();
    });
  const materials = new Map();
  const material = async (name) => {
    if (materials.has(name)) return materials.get(name);
    const m = f.materials[name];
    if (!m) throw new Error(`${cfg.name}: material "${name}" is not in fbx.materials`);
    const mat = doc
      .createMaterial(`${cfg.name}_${name}`)
      .setBaseColorTexture(await colorTexture(m, name))
      .setMetallicFactor(0)
      .setRoughnessFactor(m.roughness ?? 0.9)
      .setAlphaMode(m.cutout ? 'MASK' : 'OPAQUE')
      .setAlphaCutoff(0.5)
      .setDoubleSided(!!m.cutout);
    if (m.normal) mat.setNormalTexture(await texture(m.normal, `${cfg.name}_${name}_normal`, () => sharp(join(SRC, m.normal)).removeAlpha().png().toBuffer()));
    materials.set(name, mat);
    return mat;
  };
  // Exact FBX mesh name first, else the longest matching name prefix.
  const partFor = (meshName) => {
    const key = Object.keys(f.parts)
      .filter((k) => meshName === k || meshName.startsWith(k))
      .sort((a, b) => b.length - a.length)[0];
    return key && f.parts[key];
  };

  const mesh = doc.createMesh(cfg.name);
  const toMetres = new THREE.Matrix4().makeScale(f.unitScale ?? 1, f.unitScale ?? 1, f.unitScale ?? 1);
  const v = new THREE.Vector3();
  const meshes = [];
  root.traverse((o) => o.isMesh && meshes.push(o));
  // One primitive per part: FBX files often split a part into many meshes (one per leaf).
  const byPart = new Map();
  for (const o of meshes) {
    if (f.ignore?.test(o.name)) continue;
    const part = partFor(o.name);
    if (!part) {
      console.warn(`  ! ${cfg.name}: ignoring FBX mesh "${o.name}" (not in fbx.parts)`);
      continue;
    }
    const g = o.geometry;
    const p = g.attributes.position;
    const world = o.matrixWorld.clone().premultiply(toMetres);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
    const acc = byPart.get(part[0]) ?? { material: part[1], pos: [], nor: [], uv: [], idx: [] };
    const base = acc.pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(world);
      acc.pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(g.attributes.normal, i).applyMatrix3(normalMatrix).normalize();
      acc.nor.push(v.x, v.y, v.z);
      // FBX UVs start at the bottom of the image, glTF UVs at the top.
      acc.uv.push(g.attributes.uv.getX(i), 1 - g.attributes.uv.getY(i));
    }
    const count = g.index ? g.index.count : p.count;
    for (let i = 0; i < count; i++) acc.idx.push(base + (g.index ? g.index.getX(i) : i));
    byPart.set(part[0], acc);
  }
  for (const [part, acc] of byPart) {
    const m = { pos: Float32Array.from(acc.pos), nor: Float32Array.from(acc.nor), uv: Float32Array.from(acc.uv), idx: Uint32Array.from(acc.idx) };
    mesh.addPrimitive(writePrim(doc, buffer, m, await material(acc.material)).setName(part));
  }
  doc.createScene().addChild(doc.createNode(cfg.name).setMesh(mesh));
  return doc;
}

function writePrim(doc, buffer, m, material) {
  const prim = doc.createPrimitive().setMaterial(material);
  prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(m.pos).setBuffer(buffer));
  if (m.nor) prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(m.nor).setBuffer(buffer));
  if (m.uv) prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(m.uv).setBuffer(buffer));
  if (m.shade) prim.setAttribute('_SHADE', doc.createAccessor().setType('SCALAR').setArray(m.shade).setBuffer(buffer));
  prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(m.idx).setBuffer(buffer));
  return prim;
}

async function buildModel(cfg) {
  const src = join(SRC, cfg.src);
  if (!existsSync(src)) {
    console.warn(`  ! skipped ${cfg.name}: ${src} not found`);
    return;
  }
  const doc = cfg.fbx ? await readFbx(src, cfg) : await io.read(src);
  const root = doc.getRoot();
  // Film-quality extensions would make three.js use heavier materials.
  for (const ext of root.listExtensionsUsed()) {
    if (ext.extensionName === 'KHR_materials_specular' || ext.extensionName === 'KHR_materials_ior') ext.dispose();
  }
  for (const mat of root.listMaterials()) {
    if (cfg.foliageMatch?.test(mat.getName())) {
      // Leaves become alpha-tested cards (see leafCards).
      const tex = mat.getBaseColorTexture();
      if (tex) await addLeafAlpha(tex);
      mat.setAlphaMode('MASK').setAlphaCutoff(0.5);
    } else if (!cfg.fbx && !(cfg.keepAlpha && mat.getAlphaMode() === 'MASK')) {
      mat.setAlphaMode('OPAQUE');
    }
  }
  await doc.transform(dedup(), weld());

  const buffer = root.listBuffers()[0];
  const scene = root.listScenes()[0];
  // Each source is one model (or one variant): a name and its primitives.
  let sources;
  const originalNodes = root.listNodes();
  if (cfg.patches) {
    sources = Object.entries(cfg.patches).map(([name, patch], i) => ({ name, parts: scatter(patch, originalNodes, 77 + i), nodes: [] }));
  } else if (cfg.extract) {
    sources = Object.entries(cfg.extract).map(([name, nodeName]) => {
      const node = originalNodes.find((n) => n.getName() === nodeName);
      if (!node) throw new Error(`${cfg.name}: no node called "${nodeName}" in ${cfg.src}`);
      // Stand the object at the origin: its own x/z, its lowest point at y = 0.
      const [ox, , oz] = node.getWorldTranslation();
      const minY = getBounds(node).min[1];
      const parts = [];
      node.traverse((n) => {
        for (const prim of n.getMesh()?.listPrimitives() ?? []) {
          const matrix = [...n.getWorldMatrix()];
          matrix[12] -= ox;
          matrix[13] -= minY;
          matrix[14] -= oz;
          parts.push({ prim, matrix });
        }
      });
      return { name, parts, nodes: [] };
    });
  } else if (cfg.flatten) {
    const parts = [];
    scene.traverse((n) => {
      for (const prim of n.getMesh()?.listPrimitives() ?? []) parts.push({ prim, matrix: n.getWorldMatrix() });
    });
    sources = [{ name: cfg.name, parts, nodes: root.listNodes() }];
  } else {
    sources = scene
      .listChildren()
      .filter((n) => n.getMesh() && (!cfg.variants || cfg.variants.includes(n.getName())))
      .map((n) => ({ name: n.getName(), parts: n.getMesh().listPrimitives().map((prim) => ({ prim })), nodes: [n] }));
  }
  for (const node of [...scene.listChildren()]) scene.removeChild(node);
  if (cfg.transform) {
    for (const source of sources) {
      for (const part of source.parts) part.matrix = part.matrix ? mat4Mul(cfg.transform, part.matrix) : cfg.transform;
    }
  }

  const report = [];
  for (const source of sources) {
    const variant = cfg.variants || cfg.extract || cfg.patches ? source.name : cfg.name;
    let volume = null;
    cfg.lods.forEach((lod, li) => {
      const mesh = doc.createMesh(`${variant}_lod${li}`);
      let tris = 0;
      const parts = [];
      let prims = [];
      for (const { prim, matrix } of source.parts) {
        const matName = prim.getMaterial()?.getName() ?? '';
        const partName = prim.getName() || matName;
        let m = readPrim(prim);
        if (matrix) m = transformPrim(m, matrix);
        if (cfg.dropGround) m = dropGround(m, cfg.dropGround.maxY, cfg.dropGround.minExtent);
        if (cfg.foliageMatch?.test(matName) && lod.foliage) {
          m = leafCards(m, lod.foliage.keep, lod.foliage.scale, 1234 + li);
        } else {
          const key = Object.keys(lod.ratio).find((k) => k !== 'default' && partName.toLowerCase().includes(k));
          m = simplify(m, lod.ratio[key ?? 'default'], lod.error, cfg.acrossSeams);
        }
        m = compact(m);
        tris += m.idx.length / 3;
        if (!cfg.patches) parts.push(`${partName.replace(cfg.name, '').replace(/^_/, '') || 'base'} ${(m.idx.length / 3).toLocaleString()}`);
        prims.push({ m, material: prim.getMaterial() });
      }
      if (cfg.patches) prims = mergeByMaterial(prims);
      // All levels share the shade of the most detailed one, so switching doesn't show.
      const isLeaf = (p) => cfg.crown?.leaves.test(p.material?.getName() ?? '');
      if (cfg.crown && li === 0) volume = crownVolume(prims.filter(isLeaf).map((p) => p.m), cfg.crown.density);
      for (const p of prims) {
        const m = volume ? shadePrim(p.m, volume, isLeaf(p) ? cfg.crown.bend : 0) : p.m;
        mesh.addPrimitive(writePrim(doc, buffer, m, p.material));
      }
      const node = doc.createNode(`${variant}_lod${li}`).setMesh(mesh);
      scene.addChild(node);
      report.push(`${variant} LOD${li}: ${Math.round(tris).toLocaleString()} triangles${parts.length ? ` (${parts.join(', ')})` : ''}`);
    });
    for (const n of source.nodes) n.dispose();
  }
  if (cfg.extract || cfg.patches) for (const n of originalNodes) n.dispose();

  // Resizing an image with alpha premultiplies it, which blackens the colour
  // under fully transparent pixels. On cut-out leaves that darkens the edges
  // (and whole leaves in the distance, through mipmaps). So their colour
  // textures are redone afterwards: colour and alpha resized separately.
  const cutouts = new Map();
  for (const mat of root.listMaterials()) {
    const tex = mat.getAlphaMode() === 'MASK' ? mat.getBaseColorTexture() : null;
    if (tex) cutouts.set(tex, tex.getImage());
  }
  if (cfg.tone) {
    for (const mat of doc.getRoot().listMaterials()) {
      const tex = mat.getBaseColorTexture();
      tex.setImage(new Uint8Array(await sharp(Buffer.from(tex.getImage())).modulate(cfg.tone).png().toBuffer())).setMimeType('image/png');
      // Scans often come out too glossy for dry stone; rain adds its own shine in the game.
      mat.setMetallicRoughnessTexture(null).setMetallicFactor(0).setRoughnessFactor(0.88);
    }
  }
  await doc.transform(
    prune(),
    dedup(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [cfg.textureSize, cfg.textureSize], quality: 85 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  for (const [tex, image] of cutouts) {
    if (tex.isDisposed()) continue;
    const [width, height] = tex.getSize();
    const src = Buffer.from(image);
    // Two steps: sharp would otherwise drop the alpha only after resizing.
    const opaque = await sharp(src).removeAlpha().png().toBuffer();
    const rgb = await sharp(opaque).resize(width, height).png().toBuffer();
    const alpha = await sharp(src).extractChannel(3).resize(width, height).raw().toBuffer({ resolveWithObject: true });
    const webp = await sharp(rgb).joinChannel(alpha.data, { raw: alpha.info }).webp({ quality: 85, exact: true }).toBuffer();
    tex.setImage(new Uint8Array(webp)).setMimeType('image/webp');
  }
  const out = join(OUT, 'models', `${cfg.name}.glb`);
  mkdirSync(dirname(out), { recursive: true });
  await io.write(out, doc);
  manifest.models[cfg.name] = {
    url: `models/${cfg.name}.glb`,
    variants: sources.map((source) => (cfg.variants || cfg.extract || cfg.patches ? source.name : cfg.name)),
    lods: cfg.lods.length,
  };
  credit(cfg.credit);
  report.forEach((r) => console.log(`  ${r}`));
  console.log(`  → ${out}`);
}

async function buildTexture(cfg) {
  const src = join(SRC, cfg.src);
  if (!existsSync(src)) {
    console.warn(`  ! skipped ${cfg.name}: ${src} not found`);
    return;
  }
  let img = sharp(src).resize(cfg.size, cfg.size).removeAlpha();
  if (cfg.flipGreen) {
    // Invert the green channel: G' = 255 - G.
    img = img.recomb([
      [1, 0, 0],
      [0, -1, 0],
      [0, 0, 1],
    ]).linear([1, 1, 1], [0, 255, 0]);
  }
  const out = join(OUT, 'textures', `${cfg.name}.webp`);
  mkdirSync(dirname(out), { recursive: true });
  const buf = await img.webp({ quality: 86 }).toBuffer();
  writeFileSync(out, buf);
  // Optional Basis Universal KTX2 alongside WebP. WebP remains the runtime fallback.
  // Install KTX-Software (toktx) to enable this without adding a Node native dependency.
  let ktx2Url;
  const temp = mkdtempSync(join(tmpdir(), 'scratch-ktx2-'));
  try {
    const input = join(temp, `${cfg.name}.png`);
    const ktxOut = join(OUT, 'textures', `${cfg.name}.ktx2`);
    writeFileSync(input, await sharp(src).resize(cfg.size, cfg.size).png().toBuffer());
    const args = ['--t2', '--encode', 'uastc', '--uastc_quality', '2', '--genmipmap'];
    if (/_color$/.test(cfg.name)) args.push('--assign_oetf', 'srgb');
    args.push(ktxOut, input);
    const encoded = spawnSync('toktx', args, { encoding: 'utf8' });
    if (!encoded.error && encoded.status === 0 && existsSync(ktxOut)) ktx2Url = `textures/${cfg.name}.ktx2`;
    else if (encoded.error?.code !== 'ENOENT') console.warn(`  ! KTX2 skipped for ${cfg.name}: ${encoded.stderr || encoded.error || `toktx exited ${encoded.status}`}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  // Average colour (linear RGB), so the game can use the texture as detail
  // on top of its own colour palette.
  const { channels } = await sharp(buf).stats();
  const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  manifest.textures[cfg.name] = { url: `textures/${cfg.name}.webp`, ...(ktx2Url ? { ktx2Url } : {}), average: channels.slice(0, 3).map((ch) => +lin(ch.mean).toFixed(4)) };
  credit(cfg.credit);
  console.log(`  ${cfg.name}: ${(buf.length / 1024).toFixed(0)} KB → ${out}`);
}

// --- Radiance .hdr (RGBE) reading and writing --------------------------------

function readHdr(buf) {
  let pos = 0;
  const line = () => {
    const end = buf.indexOf(10, pos);
    const s = buf.toString('latin1', pos, end);
    pos = end + 1;
    return s;
  };
  if (!line().startsWith('#?')) throw new Error('not a Radiance HDR file');
  while (line() !== '');
  const m = /-Y (\d+) \+X (\d+)/.exec(line());
  if (!m) throw new Error('unsupported HDR orientation');
  const height = Number(m[1]);
  const width = Number(m[2]);
  const rgbe = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    if (buf[pos] === 2 && buf[pos + 1] === 2 && ((buf[pos + 2] << 8) | buf[pos + 3]) === width) {
      pos += 4;
      for (let c = 0; c < 4; c++) {
        for (let x = 0; x < width; ) {
          let count = buf[pos++];
          if (count > 128) {
            count -= 128;
            const v = buf[pos++];
            for (let k = 0; k < count; k++) rgbe[row + (x++) * 4 + c] = v;
          } else {
            for (let k = 0; k < count; k++) rgbe[row + (x++) * 4 + c] = buf[pos++];
          }
        }
      }
    } else {
      rgbe.set(buf.subarray(pos, pos + width * 4), row);
      pos += width * 4;
    }
  }
  const rgb = new Float32Array(width * height * 3);
  for (let i = 0, j = 0; i < rgbe.length; i += 4, j += 3) {
    const e = rgbe[i + 3];
    const f = e ? 2 ** (e - 136) : 0;
    rgb[j] = rgbe[i] * f;
    rgb[j + 1] = rgbe[i + 1] * f;
    rgb[j + 2] = rgbe[i + 2] * f;
  }
  return { width, height, rgb };
}

function writeHdr(img) {
  const header = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${img.height} +X ${img.width}\n`, 'latin1');
  const out = Buffer.alloc(img.width * img.height * 4);
  for (let i = 0, j = 0; j < img.rgb.length; i += 4, j += 3) {
    const max = Math.max(img.rgb[j], img.rgb[j + 1], img.rgb[j + 2]);
    if (max < 1e-32) continue;
    const e = Math.floor(Math.log2(max)) + 1;
    const v = 256 / 2 ** e;
    out[i] = Math.min(255, img.rgb[j] * v);
    out[i + 1] = Math.min(255, img.rgb[j + 1] * v);
    out[i + 2] = Math.min(255, img.rgb[j + 2] * v);
    out[i + 3] = e + 128;
  }
  return Buffer.concat([header, out]);
}

async function buildEnvironment(cfg) {
  const src = join(SRC, cfg.src);
  if (!existsSync(src)) {
    console.warn(`  ! skipped ${cfg.name}: ${src} not found`);
    return;
  }
  const { readFileSync } = await import('node:fs');
  let img = readHdr(readFileSync(src));
  // Box-filter down to the target width.
  while (img.width > cfg.width) {
    const w = img.width >> 1;
    const h = img.height >> 1;
    const rgb = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 3; c++) {
          const at = (yy, xx) => img.rgb[(yy * img.width + xx) * 3 + c];
          rgb[(y * w + x) * 3 + c] = (at(2 * y, 2 * x) + at(2 * y, 2 * x + 1) + at(2 * y + 1, 2 * x) + at(2 * y + 1, 2 * x + 1)) / 4;
        }
      }
    }
    img = { width: w, height: h, rgb };
  }
  // Find the sun (brightest pixel) so the game can line it up with its own sun.
  let best = 0;
  let bi = 0;
  for (let i = 0; i < img.rgb.length; i += 3) {
    const lum = img.rgb[i] * 0.2126 + img.rgb[i + 1] * 0.7152 + img.rgb[i + 2] * 0.0722;
    if (lum > best) {
      best = lum;
      bi = i / 3;
    }
  }
  const u = ((bi % img.width) + 0.5) / img.width;
  const v = 1 - (Math.floor(bi / img.width) + 0.5) / img.height;
  const azimuth = (u - 0.5) * Math.PI * 2; // three.js equirect: atan2(dir.z, dir.x)
  const elevation = (v - 0.5) * Math.PI;
  const out = join(OUT, 'env', `${cfg.name}.hdr`);
  mkdirSync(dirname(out), { recursive: true });
  const buf = writeHdr(img);
  writeFileSync(out, buf);
  manifest.environment = { url: `env/${cfg.name}.hdr`, sunAzimuth: +azimuth.toFixed(4), sunElevation: +elevation.toFixed(4) };
  credit(cfg.credit);
  console.log(`  ${cfg.name}: ${img.width}×${img.height}, ${(buf.length / 1024).toFixed(0)} KB, sun at ${((azimuth * 180) / Math.PI).toFixed(0)}° / ${((elevation * 180) / Math.PI).toFixed(0)}° → ${out}`);
}

await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;
// `npm run assets -- boulder character` rebuilds only what's named, keeping the rest.
const only = process.argv.slice(2);
const wanted = (name) => !only.length || only.includes(name);
if (only.length) {
  Object.assign(manifest, JSON.parse(readFileSync(join(OUT, 'assets.json'), 'utf8')));
  // Credits follow CREDITS even for what isn't rebuilt: new wording comes through, dropped assets go.
  const known = new Map([...Object.values(CREDITS), ...Object.values(CHARACTER.credits)].map((c) => [c.title, c]));
  for (const name of Object.keys(manifest.models)) if (!MODELS.some((m) => m.name === name)) delete manifest.models[name];
  manifest.credits = manifest.credits.filter((c) => known.has(c.title)).map((c) => ({ ...known.get(c.title) }));
}
console.log('Models');
for (const m of MODELS) if (wanted(m.name)) await buildModel(m);
console.log('Textures');
for (const t of TEXTURES) if (wanted(t.name)) await buildTexture(t);
if (wanted('environment')) {
  console.log('Environment');
  await buildEnvironment(ENVIRONMENT);
}
if (wanted('character')) {
  console.log('Character');
  manifest.character = (await buildCharacter(io, SRC, OUT, credit)) ?? undefined;
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'assets.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Manifest → ${join(OUT, 'assets.json')}`);
writeFileSync(join(OUT, 'CREDITS.md'), creditsMarkdown(manifest.credits));
console.log(`Credits → ${join(OUT, 'CREDITS.md')}`);

function creditsMarkdown(credits) {
  const cell = (v) => String(v ?? '').replace(/\|/g, '\\|');
  const rows = credits.map((c) => `| ${cell(c.title)} | ${cell(c.author ?? '')} | ${cell(c.usedFor)} | ${c.url ? `[${cell(c.source)}](${c.url})` : cell(c.source)} | ${cell(c.licence)} |`);
  const out = [
    '# Art credits',
    '',
    'Generated by `npm run assets` from the `CREDITS` list in `scripts/build-assets.mjs`: edit it there.',
    'The game shows the same list under Menu → Credits.',
    '',
    '| Asset | Author | Used for | Source | Licence |',
    '| ----- | ------ | -------- | ------ | ------- |',
    ...rows,
    '',
  ];
  const has = (licence) => credits.some((c) => c.licence === licence);
  if (has('CC0')) out.push('CC0 assets need no attribution; Poly Haven appreciates a link.', '');
  const ccBy = credits.filter((c) => c.licence === 'CC BY');
  if (ccBy.length) {
    out.push(
      'CC BY assets: commercial use is fine, as long as the game credits each one (title and',
      'author), names the licence, and says how it was changed. The game does this on its',
      'Credits page. Changes made here:',
      '',
      ...ccBy.map((c) => `- ${c.title}${c.author ? ` by ${c.author}` : ''}: ${c.changes ?? 'none'}`),
      '',
    );
  }
  if (credits.some((c) => Object.values(c).some((v) => /to (check|fill in)/.test(v)))) {
    out.push('Entries marked "to fill in" or "to check" still need their details before the game is published.', '');
  }
  out.push('All files here were optimised for the web by `scripts/build-assets.mjs`.', '');
  return out.join('\n');
}
