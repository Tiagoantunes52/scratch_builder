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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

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
 *
 * fbx: the source is an FBX file with separate texture images.
 *   parts     – FBX mesh name (or name prefix) → [part, material]. Part names
 *               can key `ratio` above; several parts can share a material.
 *   materials – per material: `color` image, optional `opacity` image (else
 *               the colour image's own alpha), optional `normal` map,
 *               `cutout` for alpha-tested leaves, and `roughness`.
 *   unitScale – to metres (3ds Max files are usually in centimetres).
 */
const CORDYLINE_ATLAS = {
  color: 'texturesfree/TexturesFREE/CordylineFREE_BaseColor.png',
  opacity: 'texturesfree/TexturesFREE/CordylineFREE_Opacity.png',
  normal: 'texturesfree/TexturesFREE/CordylineFREE_Normal.png',
};

const MODELS = [
  {
    name: 'island_tree',
    src: 'island_tree_03_4k.gltf/island_tree_03_4k.gltf',
    textureSize: 1024,
    foliageMatch: /leaves/i,
    // The scan includes a patch of sand under the roots; the game has its own ground.
    dropGround: { maxY: 0.12, minExtent: 0.8 },
    lods: [
      { foliage: { keep: 0.16, scale: 1.85 }, ratio: { default: 0.15, branches: 0.004 }, error: 0.02 },
      { foliage: { keep: 0.012, scale: 4.6 }, ratio: { default: 0.02, branches: 0.0005 }, error: 0.1 },
    ],
  },
  {
    name: 'anthurium',
    src: 'anthurium_botany_01_4k.gltf/anthurium_botany_01_4k.gltf',
    textureSize: 1024,
    // Each node in the file is a separate plant; keep the three fullest.
    variants: ['anthurium_botany_01_a', 'anthurium_botany_01_b', 'anthurium_botany_01_c'],
    lods: [{ ratio: { default: 0.09 }, error: 0.006 }],
  },
  {
    // "Cordyline indivisa" by Katerina Bondarenko (Fab): the cabbage tree.
    name: 'cordyline',
    src: 'cordylinefree.fbx',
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
    // "Free game ready palm" (FBX): a fan palm, already light (≈3,400 triangles).
    name: 'fan_palm',
    src: 'free-game-ready-palm/source/Palm.fbx',
    textureSize: 1024,
    fbx: {
      // The file is ≈41 m tall in its own units; this makes an ≈8 m palm.
      unitScale: 0.002,
      parts: { PalmBark: ['bark', 'bark'], PalmLeaf: ['fronds', 'fronds'] },
      materials: {
        bark: {
          color: 'free-game-ready-palm/textures/PalmBark_BaseColor.png',
          normal: 'free-game-ready-palm/textures/PalmBark_Normal.png',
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
const ENVIRONMENT = { name: 'environment', src: 'quarry_02_2k.hdr', width: 1024 };

/**
 * Normal maps must be OpenGL-style (green = up), which is what Poly Haven and
 * Megascans downloads (including their "ue" packs) already are. For a
 * DirectX-style map, add `flipGreen: true`.
 */
const TEXTURES = [
  // Megascans "Thai Rippled Sand" (2 m scan): dry beach.
  { name: 'sand_color', src: 'thai_rippled_sand_tdplebfn_2k_ue_mid/Textures/T_tdplebfn_2K_B.png', size: 2048 },
  { name: 'sand_normal', src: 'thai_rippled_sand_tdplebfn_2k_ue_mid/Textures/T_tdplebfn_2K_N.png', size: 2048 },
  // Poly Haven "Aerial Beach 01": wet sand and the lagoon floor.
  { name: 'seabed_color', src: 'aerial_beach_01_4k.gltf/textures/aerial_beach_01_diff_4k.jpg', size: 1024 },
  { name: 'seabed_normal', src: 'aerial_beach_01_4k.gltf/textures/aerial_beach_01_nor_gl_4k.jpg', size: 1024 },
  // Megascans "Layered Rock Cliff" (2 m scan, strata run left to right): rocky highlands and cliffs.
  { name: 'rock_color', src: 'layered_rock_cliff_thfkchjs_2k/Layered_Rock_Cliff_thfkchjs_2K_BaseColor.jpg', size: 2048 },
  { name: 'rock_normal', src: 'layered_rock_cliff_thfkchjs_2k/Layered_Rock_Cliff_thfkchjs_2K_Normal.jpg', size: 1024 },
  // Megascans "Soil Cracked" (0.9 m scan with small sprouts): jungle floor.
  { name: 'soil_color', src: 'soil_cracked_okoro0_2k/Soil_Cracked_okorO0_2K_BaseColor.jpg', size: 1024 },
  { name: 'soil_normal', src: 'soil_cracked_okoro0_2k/Soil_Cracked_okorO0_2K_Normal.jpg', size: 1024 },
  // Poly Haven "Leafy Grass" (2 m): grassland.
  { name: 'grass_color', src: 'leafy_grass_2k.gltf/textures/leafy_grass_diff_2k.jpg', size: 1024 },
  { name: 'grass_normal', src: 'leafy_grass_2k.gltf/textures/leafy_grass_nor_gl_2k.jpg', size: 1024 },
];

// ---------------------------------------------------------------------------

/** Written to public/assets/assets.json so the game knows what exists. */
const manifest = { models: {}, textures: {}, environment: null };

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
  // Foliage lighting: bend each card's normal outward from the canopy centre,
  // so the crown is lit like one soft volume instead of thousands of flat cards.
  const cards = pos.length / 12;
  const cc = [0, 0, 0];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) cc[k] += pos[i + k] / (pos.length / 3);
  for (let c = 0; c < cards; c++) {
    const mid = [0, 0, 0];
    for (let q = 0; q < 4; q++) for (let k = 0; k < 3; k++) mid[k] += pos[(c * 4 + q) * 3 + k] / 4;
    const out = mid.map((x, k) => x - cc[k] + (k === 1 ? 0.6 : 0));
    const ol = Math.hypot(...out) || 1;
    const ln = [nor[c * 12], nor[c * 12 + 1], nor[c * 12 + 2]];
    const flip = ln[0] * out[0] + ln[1] * out[1] + ln[2] * out[2] < 0 ? -1 : 1;
    const nn = ln.map((x, k) => x * flip * 0.3 + (out[k] / ol) * 0.7);
    const nl = Math.hypot(...nn) || 1;
    for (let q = 0; q < 4; q++) for (let k = 0; k < 3; k++) nor[(c * 4 + q) * 3 + k] = nn[k] / nl;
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

function simplify(m, ratio, error) {
  if (ratio >= 1) return m;
  const target = Math.max(3, Math.floor((m.idx.length * ratio) / 3) * 3);
  const [idx] = MeshoptSimplifier.simplify(m.idx, m.pos, 3, target, error, ['Prune']);
  return { ...m, idx };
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
  return { pos: take(m.pos, 3), nor: take(m.nor, 3), uv: take(m.uv, 2), idx };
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
    } else if (!cfg.fbx) {
      mat.setAlphaMode('OPAQUE');
    }
  }
  await doc.transform(dedup(), weld());

  const buffer = root.listBuffers()[0];
  const scene = root.listScenes()[0];
  const sources = scene.listChildren().filter((n) => n.getMesh() && (!cfg.variants || cfg.variants.includes(n.getName())));
  for (const node of [...scene.listChildren()]) scene.removeChild(node);

  const report = [];
  for (const srcNode of sources) {
    const variant = cfg.variants ? srcNode.getName() : cfg.name;
    cfg.lods.forEach((lod, li) => {
      const mesh = doc.createMesh(`${variant}_lod${li}`);
      let tris = 0;
      const parts = [];
      for (const prim of srcNode.getMesh().listPrimitives()) {
        const matName = prim.getMaterial()?.getName() ?? '';
        const partName = prim.getName() || matName;
        let m = readPrim(prim);
        if (cfg.dropGround) m = dropGround(m, cfg.dropGround.maxY, cfg.dropGround.minExtent);
        if (cfg.foliageMatch?.test(matName) && lod.foliage) {
          m = leafCards(m, lod.foliage.keep, lod.foliage.scale, 1234 + li);
        } else {
          const key = Object.keys(lod.ratio).find((k) => k !== 'default' && partName.toLowerCase().includes(k));
          m = simplify(m, lod.ratio[key ?? 'default'], lod.error);
        }
        m = compact(m);
        tris += m.idx.length / 3;
        parts.push(`${partName.replace(cfg.name, '').replace(/^_/, '') || 'base'} ${(m.idx.length / 3).toLocaleString()}`);
        mesh.addPrimitive(writePrim(doc, buffer, m, prim.getMaterial()));
      }
      const node = doc.createNode(`${variant}_lod${li}`).setMesh(mesh);
      scene.addChild(node);
      report.push(`${variant} LOD${li}: ${Math.round(tris).toLocaleString()} triangles (${parts.join(', ')})`);
    });
    srcNode.dispose();
  }

  // Resizing an image with alpha premultiplies it, which blackens the colour
  // under fully transparent pixels. On cut-out leaves that darkens the edges
  // (and whole leaves in the distance, through mipmaps). So their colour
  // textures are redone afterwards: colour and alpha resized separately.
  const cutouts = new Map();
  for (const mat of root.listMaterials()) {
    const tex = mat.getAlphaMode() === 'MASK' ? mat.getBaseColorTexture() : null;
    if (tex) cutouts.set(tex, tex.getImage());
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
    variants: sources.map((n) => (cfg.variants ? n.getName() : cfg.name)),
    lods: cfg.lods.length,
  };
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
  // Average colour (linear RGB), so the game can use the texture as detail
  // on top of its own colour palette.
  const { channels } = await sharp(buf).stats();
  const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  manifest.textures[cfg.name] = { url: `textures/${cfg.name}.webp`, average: channels.slice(0, 3).map((ch) => +lin(ch.mean).toFixed(4)) };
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
  console.log(`  ${cfg.name}: ${img.width}×${img.height}, ${(buf.length / 1024).toFixed(0)} KB, sun at ${((azimuth * 180) / Math.PI).toFixed(0)}° / ${((elevation * 180) / Math.PI).toFixed(0)}° → ${out}`);
}

await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;
console.log('Models');
for (const m of MODELS) await buildModel(m);
console.log('Textures');
for (const t of TEXTURES) await buildTexture(t);
console.log('Environment');
await buildEnvironment(ENVIRONMENT);
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'assets.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Manifest → ${join(OUT, 'assets.json')}`);
