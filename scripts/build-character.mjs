/**
 * Player character: two realistic bodies made with MakeHuman (MPFB, CC0; see
 * scripts/blender/make_characters.py) and Quaternius' "Universal Animation
 * Library" 1 + 2 (clips). Both use Unreal-style bone names; the game turns
 * the clips to fit the bodies' own rest pose when it loads them.
 *
 * Writes:
 *   models/character_<body>.glb  skinned body, eyes, brows, plus clothes made
 *                                here (see makeClothes) — no clips
 *   models/character_hair.glb    hair styles as plain meshes in the Head bone's
 *                                space: the game parents them to that bone
 *   models/character_anims.glb   a bare skeleton with the clips the game uses
 *
 * The clips keep their rotations, plus the pelvis position (scaled per body
 * by the game, so feet stay on the ground for taller or shorter bodies).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Document } from '@gltf-transform/core';
import { dedup, meshopt, prune, resample, textureCompress } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const UAL1 = 'Universal Animation Library[Standard]/Universal Animation Library[Standard]/Unreal-Godot';
const UAL2 = 'Universal Animation Library 2[Standard]/Universal Animation Library 2[Standard]/Unreal-Godot';

export const CHARACTER = {
  credits: {
    bodies: {
      title: 'MakeHuman system assets',
      author: 'MakeHuman Community',
      source: 'MakeHuman (MPFB)',
      url: 'https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html',
      licence: 'CC0',
      usedFor: 'The player character (bodies, skin, eyes and hair)',
    },
    anims: {
      title: 'Universal Animation Library 1 and 2',
      author: 'Quaternius',
      source: 'quaternius.com',
      url: 'https://quaternius.com',
      licence: 'CC0',
      usedFor: 'Player animations',
    },
  },
  /** Made by scripts/blender/make_characters.py. */
  bodies: {
    male: { src: 'mpfb/body_male.glb' },
    female: { src: 'mpfb/body_female.glb' },
  },
  textureSize: 1024,
  /** Hair styles are in the body files, as meshes named hair_<style>. */
  hairTextureSize: 512,
  anims: {
    files: [`${UAL1}/UAL1_Standard.glb`, `${UAL2}/UAL2_Standard.glb`],
    /** Same clips with root motion: only read to measure how fast each one moves. */
    rootMotion: [`${UAL1}/UAL1_Standard_RM.glb`, `${UAL2}/UAL2_Standard_RM.glb`],
    clips: [
      'Idle_Loop', 'Idle_FoldArms_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop',
      'Jump_Start', 'Jump_Loop', 'Jump_Land', 'Swim_Idle_Loop', 'Swim_Fwd_Loop',
      'TreeChopping_Loop', 'Fixing_Kneeling', 'Farm_Harvest', 'Farm_PlantSeed', 'PickUp_Table', 'Consume', 'OverhandThrow', 'LayToIdle',
    ],
    /** Clips whose ground speed (m/s) the game needs to match feet to movement. */
    moving: ['Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Swim_Fwd_Loop'],
  },
  /**
   * Clothes: a T-shirt and shorts grown out of the body itself, so they bend
   * with it. Heights are relative to the body's joints (metres).
   */
  clothes: {
    shirt: { offset: 0.014, flare: 0.022, sleeve: 0.17, collar: 0.1, neck: 0.02, neckFront: 0.03, waist: 0.04 },
    shorts: { offset: 0.01, flare: 0.026, waist: 0.1, aboveKnee: 0.1 },
  },
};

// ---------------------------------------------------------------------------

/**
 * The base characters' .gltf files point at "<name>_png.png" images that the
 * download doesn't have; fall back to "<name>.png" next to them.
 */
async function readGltf(io, path) {
  const json = JSON.parse(readFileSync(path, 'utf8'));
  const dir = dirname(path);
  const resources = {};
  for (const img of json.images ?? []) {
    if (!img.uri) continue;
    if (!existsSync(join(dir, img.uri))) img.uri = img.uri.replace(/_png\.png$/, '.png');
    resources[img.uri] = new Uint8Array(readFileSync(join(dir, decodeURIComponent(img.uri))));
  }
  for (const b of json.buffers ?? []) if (b.uri) resources[b.uri] = new Uint8Array(readFileSync(join(dir, decodeURIComponent(b.uri))));
  return io.readJSON({ json, resources });
}

const drop = ['TEXCOORD_1', 'TEXCOORD_2', 'TEXCOORD_3', 'COLOR_0', 'COLOR_1'];

/** Remove attributes only the source engines' shaders use (vertex colours would tint three.js materials). */
function stripAttributes(root) {
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) for (const s of drop) if (prim.getAttribute(s)) prim.setAttribute(s, null);
  }
}

/** Store clip rotations as 16-bit (plenty for joint angles; a quarter of the size). */
function quantizeRotations(doc) {
  for (const anim of doc.getRoot().listAnimations()) {
    for (const ch of anim.listChannels()) {
      if (ch.getTargetPath() !== 'rotation') continue;
      const out = ch.getSampler().getOutput();
      if (out.getComponentType() !== 5126) continue;
      const src = out.getArray();
      const q = new Int16Array(src.length);
      for (let i = 0; i < src.length; i++) q[i] = Math.round(Math.max(-1, Math.min(1, src[i])) * 32767);
      out.setArray(q).setNormalized(true);
    }
  }
}

async function finish(io, doc, out, size) {
  await doc.transform(prune(), dedup(), resample({ tolerance: 5e-4 }), quantizeRotations);
  await doc.transform(
    prune(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [size, size], quality: 85 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  await io.write(out, doc);
}

function jointPositions(skin) {
  const map = {};
  for (const j of skin.listJoints()) map[j.getName()] = j.getWorldTranslation();
  return map;
}

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Grow a T-shirt and shorts out of the body mesh: triangles in each region are
 * copied, pushed out along the normal (more towards the hems, so they hang a
 * little loose), and keep the body's skin weights. Body triangles fully under
 * the clothes are removed; one ring is kept under each hem so there are no
 * gaps.
 */
function makeClothes(doc, prim, skin, cfg) {
  const P = prim.getAttribute('POSITION');
  const N = prim.getAttribute('NORMAL');
  const J = prim.getAttribute('JOINTS_0');
  const W = prim.getAttribute('WEIGHTS_0');
  const I = prim.getIndices();
  const count = P.getCount();
  const names = skin.listJoints().map((j) => j.getName());
  const jp = jointPositions(skin);

  // Welded vertex ids (UV seams split vertices; clothes must not crack there).
  const weldId = new Int32Array(count);
  const keyOf = new Map();
  const p = [];
  for (let i = 0; i < count; i++) {
    P.getElement(i, p);
    const key = p.map((v) => Math.round(v * 1e4)).join(',');
    if (!keyOf.has(key)) keyOf.set(key, keyOf.size);
    weldId[i] = keyOf.get(key);
  }
  const avgNormal = new Float32Array(keyOf.size * 3);
  const n = [];
  for (let i = 0; i < count; i++) {
    N.getElement(i, n);
    for (let c = 0; c < 3; c++) avgNormal[weldId[i] * 3 + c] += n[c];
  }
  for (let k = 0; k < keyOf.size; k++) {
    const l = Math.hypot(avgNormal[k * 3], avgNormal[k * 3 + 1], avgNormal[k * 3 + 2]) || 1;
    for (let c = 0; c < 3; c++) avgNormal[k * 3 + c] /= l;
  }

  // Dominant joint per vertex.
  const dom = new Array(count);
  const j = [];
  const w = [];
  for (let i = 0; i < count; i++) {
    J.getElement(i, j);
    W.getElement(i, w);
    let best = 0;
    for (let k = 1; k < 4; k++) if (w[k] > w[best]) best = k;
    dom[i] = names[j[best]];
  }

  const s = cfg.shirt;
  const sh = cfg.shorts;
  const pelvisY = jp.pelvis[1];
  const neckY = jp.neck_01[1];
  const shoulderX = Math.abs(jp.upperarm_l[0]);
  const kneeY = jp.calf_l[1];
  const torso = /^(pelvis|spine_0[123]|clavicle_[lr])$/;
  const shirtBottom = pelvisY + sh.waist - s.waist;
  const shortsTop = pelvisY + sh.waist;
  const shortsBottom = kneeY + sh.aboveKnee;
  const sleeveEnd = shoulderX + s.sleeve;

  const inShirt = new Uint8Array(count);
  const inShorts = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    P.getElement(i, p);
    const [x, y, z] = p;
    const ax = Math.abs(x);
    // Round collar around the neck, a little lower at the front.
    const fromNeck = Math.hypot(x - jp.neck_01[0], z - jp.neck_01[2]);
    const collarY = neckY - s.neck - (z > jp.neck_01[2] ? s.neckFront * smooth(0, 0.1, z - jp.neck_01[2]) : 0);
    const neckHole = fromNeck < s.collar && y > collarY;
    const d = dom[i];
    inShirt[i] = !neckHole && ((torso.test(d) && y >= shirtBottom) || (/^upperarm_/.test(d) && ax <= sleeveEnd)) ? 1 : 0;
    inShorts[i] = /^(pelvis|spine_01|thigh_[lr])$/.test(d) && y <= shortsTop && y >= shortsBottom ? 1 : 0;
  }

  const idx = I.getArray();
  const triCount = idx.length / 3;
  const shirtTris = [];
  const shortsTris = [];
  const covered = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];
    const sT = inShirt[a] && inShirt[b] && inShirt[c];
    const pT = inShorts[a] && inShorts[b] && inShorts[c];
    if (sT) shirtTris.push(t);
    if (pT) shortsTris.push(t);
    covered[t] = sT || pT ? 1 : 0;
  }
  // A welded vertex is hidden when every triangle around it is under clothes.
  const exposed = new Uint8Array(keyOf.size);
  for (let t = 0; t < triCount; t++) {
    if (covered[t]) continue;
    for (let k = 0; k < 3; k++) exposed[weldId[idx[t * 3 + k]]] = 1;
  }
  const keep = [];
  let removed = 0;
  for (let t = 0; t < triCount; t++) {
    const hidden = covered[t] && [0, 1, 2].every((k) => !exposed[weldId[idx[t * 3 + k]]]);
    if (hidden) removed++;
    else keep.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
  }
  I.setArray(new Uint32Array(keep));

  const buffer = doc.getRoot().listBuffers()[0];
  /**
   * One piece of clothing: the triangles, pushed out along the normal, then
   * smoothed (cloth bridges the dips between muscles) with normals recomputed
   * from the result. The hem stays put.
   */
  const shell = (name, color, tris, offsetOf) => {
    // Work on welded vertices so seams move together.
    const ids = new Map(); // weld id → local index
    for (const t of tris) for (let k = 0; k < 3; k++) {
      const id = weldId[idx[t * 3 + k]];
      if (!ids.has(id)) ids.set(id, ids.size);
    }
    const nv = ids.size;
    const pos = new Float64Array(nv * 3);
    const seen = new Uint8Array(nv);
    for (const t of tris) for (let k = 0; k < 3; k++) {
      const v = idx[t * 3 + k];
      const li = ids.get(weldId[v]);
      if (seen[li]) continue;
      seen[li] = 1;
      P.getElement(v, p);
      const off = offsetOf(p);
      for (let c = 0; c < 3; c++) pos[li * 3 + c] = p[c] + avgNormal[weldId[v] * 3 + c] * off;
    }
    const faces = tris.map((t) => [0, 1, 2].map((k) => ids.get(weldId[idx[t * 3 + k]])));
    const edgeUse = new Map();
    const nbrs = Array.from({ length: nv }, () => new Set());
    for (const f of faces) for (let k = 0; k < 3; k++) {
      const a = f[k];
      const b = f[(k + 1) % 3];
      nbrs[a].add(b);
      nbrs[b].add(a);
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
    }
    const pinned = new Uint8Array(nv);
    for (const [key, used] of edgeUse) if (used === 1) for (const v of key.split(',')) pinned[+v] = 1;
    // Taubin smoothing: alternate shrink and inflate steps so the shape keeps its size.
    const tmp = new Float64Array(nv * 3);
    for (let it = 0; it < 24; it++) {
      const f = it % 2 ? -0.53 : 0.5;
      for (let v = 0; v < nv; v++) {
        for (let c = 0; c < 3; c++) tmp[v * 3 + c] = pos[v * 3 + c];
        if (pinned[v] || !nbrs[v].size) continue;
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          for (const u of nbrs[v]) sum += pos[u * 3 + c];
          tmp[v * 3 + c] += f * (sum / nbrs[v].size - pos[v * 3 + c]);
        }
      }
      pos.set(tmp);
    }
    const nrm = new Float64Array(nv * 3);
    for (const [a, b, c] of faces) {
      const e1 = [0, 1, 2].map((i) => pos[b * 3 + i] - pos[a * 3 + i]);
      const e2 = [0, 1, 2].map((i) => pos[c * 3 + i] - pos[a * 3 + i]);
      const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      for (const v of [a, b, c]) for (let i = 0; i < 3; i++) nrm[v * 3 + i] += fn[i];
    }
    for (let v = 0; v < nv; v++) {
      const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
      for (let i = 0; i < 3; i++) nrm[v * 3 + i] /= l;
    }

    // Write out per original vertex (UVs may differ across a seam).
    const remap = new Map();
    const outPos = [];
    const outNor = [];
    const joints = [];
    const weights = [];
    const out = [];
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const v = idx[t * 3 + k];
        if (!remap.has(v)) {
          remap.set(v, remap.size);
          const li = ids.get(weldId[v]);
          outPos.push(pos[li * 3], pos[li * 3 + 1], pos[li * 3 + 2]);
          outNor.push(nrm[li * 3], nrm[li * 3 + 1], nrm[li * 3 + 2]);
          joints.push(...J.getElement(v, j));
          weights.push(...W.getElement(v, w));
        }
        out.push(remap.get(v));
      }
    }
    // Distinct colours also keep dedup() from merging the two materials.
    const material = doc.createMaterial(name).setBaseColorFactor([...color, 1]).setRoughnessFactor(0.95).setMetallicFactor(0).setDoubleSided(true);
    const prim2 = doc.createPrimitive().setMaterial(material);
    const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buffer);
    prim2.setAttribute('POSITION', acc('VEC3', new Float32Array(outPos)));
    prim2.setAttribute('NORMAL', acc('VEC3', new Float32Array(outNor)));
    prim2.setAttribute('JOINTS_0', acc('VEC4', new Uint16Array(joints)));
    prim2.setAttribute('WEIGHTS_0', acc('VEC4', new Float32Array(weights)));
    prim2.setIndices(acc('SCALAR', new Uint32Array(out)));
    return prim2;
  };

  const shirt = shell('shirt', [0.6, 0.2, 0.13], shirtTris, ([x, y]) => {
    const ax = Math.abs(x);
    const hem = ax > shoulderX ? smooth(sleeveEnd - 0.08, sleeveEnd, ax) : smooth(shirtBottom + 0.16, shirtBottom, y);
    return s.offset + s.flare * hem;
  });
  const shorts = shell('shorts', [0.69, 0.6, 0.42], shortsTris, ([, y]) => sh.offset + sh.flare * smooth(shortsBottom + 0.16, shortsBottom, y));
  return { shirt, shorts, removed, shirtTris: shirtTris.length, shortsTris: shortsTris.length };
}

async function imageBytes(path) {
  return new Uint8Array(await sharp(path).png().toBuffer());
}

/** MPFB's names for the two bones whose names differ from the clips'. */
const BONE_NAMES = { head: 'Head', Root: 'root' };

async function buildBody(io, SRC, OUT, name, cfg) {
  const doc = await io.read(join(SRC, cfg.src));
  const root = doc.getRoot();
  for (const node of root.listNodes()) if (BONE_NAMES[node.getName()]) node.setName(BONE_NAMES[node.getName()]);
  // Hair goes in its own file (buildHair); the body keeps skin, eyes, brows and lashes.
  for (const node of root.listNodes()) if (node.getName().startsWith('hair_')) node.dispose();
  let bodyPrim = null;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const mat = prim.getMaterial();
      const matName = mat.getName();
      // Named for the game, which tints skin, brows and clothes. MPFB marks them all as blended.
      if (/eyebrow|eyelash/i.test(matName)) {
        mat.setName('brows').setAlphaMode('MASK').setAlphaCutoff(0.4).setNormalTexture(null);
      } else if (/low-poly|eye/i.test(matName)) {
        mat.setName('eyes').setAlphaMode('OPAQUE');
      } else {
        mat.setName('skin').setAlphaMode('OPAQUE').setRoughnessFactor(Math.max(0.55, mat.getRoughnessFactor()));
        bodyPrim = prim;
      }
    }
  }
  if (!bodyPrim) throw new Error(`${cfg.src}: no body mesh`);
  const bodyMesh = root.listMeshes().find((m) => m.listPrimitives().includes(bodyPrim));
  const skin = root.listNodes().find((nd) => nd.getMesh() === bodyMesh).getSkin();
  const clothes = makeClothes(doc, bodyPrim, skin, CHARACTER.clothes);
  bodyMesh.addPrimitive(clothes.shirt).addPrimitive(clothes.shorts);
  const pelvis = skin.listJoints().find((jt) => jt.getName() === 'pelvis').getWorldTranslation();
  const out = join(OUT, 'models', `character_${name}.glb`);
  await finish(io, doc, out, CHARACTER.textureSize);
  console.log(`  ${name}: shirt ${clothes.shirtTris} + shorts ${clothes.shortsTris} triangles, ${clothes.removed} body triangles hidden → ${out}`);
  return { url: `models/character_${name}.glb`, pelvisHeight: +pelvis[1].toFixed(4), retarget: true };
}

/**
 * Hair styles as plain meshes in Head-bone space (every vertex follows the
 * head only), named <style>_<body>: each body has hair fitted to its head.
 */
async function buildHair(io, SRC, OUT) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('hair');
  const styles = {};
  for (const [body, cfg] of Object.entries(CHARACTER.bodies)) {
    const path = join(SRC, cfg.src);
    if (!existsSync(path)) continue;
    const src = await io.read(path);
    const srcRoot = src.getRoot();
    const skin = srcRoot.listSkins()[0];
    const head = skin.listJoints().findIndex((jt) => jt.getName() === 'head' || jt.getName() === 'Head');
    const m = skin.getInverseBindMatrices().getElement(head, []);
    for (const node of srcRoot.listNodes()) {
      const style = node.getName().match(/^hair_(.+)$/)?.[1];
      if (!style || !node.getMesh()) continue;
      const mesh = doc.createMesh(`${style}_${body}`);
      for (const prim of node.getMesh().listPrimitives()) {
        const P = prim.getAttribute('POSITION');
        const N = prim.getAttribute('NORMAL');
        const UV = prim.getAttribute('TEXCOORD_0');
        const pos = new Float32Array(P.getCount() * 3);
        const nor = new Float32Array(P.getCount() * 3);
        const uv = UV ? new Float32Array(P.getCount() * 2) : null;
        const v = [];
        for (let i = 0; i < P.getCount(); i++) {
          P.getElement(i, v);
          for (let r = 0; r < 3; r++) pos[i * 3 + r] = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r];
          N.getElement(i, v);
          // The bind matrices are rigid, so normals take the same rotation.
          for (let r = 0; r < 3; r++) nor[i * 3 + r] = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2];
          if (uv) {
            UV.getElement(i, v);
            uv.set(v.slice(0, 2), i * 2);
          }
        }
        const from = prim.getMaterial();
        const mat = doc.createMaterial(`hair_${style}`).setBaseColorFactor([1, 1, 1, 1]).setRoughnessFactor(0.6).setMetallicFactor(0).setAlphaMode('MASK').setAlphaCutoff(0.35).setDoubleSided(true);
        const color = from.getBaseColorTexture();
        if (color) mat.setBaseColorTexture(doc.createTexture().setImage(color.getImage()).setMimeType(color.getMimeType()));
        const normal = from.getNormalTexture();
        if (normal) mat.setNormalTexture(doc.createTexture().setImage(normal.getImage()).setMimeType(normal.getMimeType()));
        const out = doc.createPrimitive().setMaterial(mat);
        out.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buffer));
        out.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(nor).setBuffer(buffer));
        if (uv) out.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uv).setBuffer(buffer));
        out.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(prim.getIndices().getArray())).setBuffer(buffer));
        mesh.addPrimitive(out);
      }
      scene.addChild(doc.createNode(`${style}_${body}`).setMesh(mesh));
      styles[`${style}_${body}`] = body;
    }
  }
  const out = join(OUT, 'models', 'character_hair.glb');
  await finish(io, doc, out, CHARACTER.hairTextureSize);
  console.log(`  hair: ${Object.keys(styles).join(', ')} → ${out}`);
  return { url: 'models/character_hair.glb', styles };
}

/** Ground speed of a clip with root motion (m/s). */
function rootSpeed(anim) {
  for (const ch of anim.listChannels()) {
    if (ch.getTargetPath() !== 'translation' || ch.getTargetNode().getName() !== 'root') continue;
    const o = ch.getSampler().getOutput();
    const i = ch.getSampler().getInput();
    const a = o.getElement(0, []);
    const b = o.getElement(o.getCount() - 1, []);
    const dur = i.getMax([])[0] - i.getMin([])[0];
    return Math.hypot(b[0] - a[0], b[2] - a[2]) / dur;
  }
  return 0;
}

async function buildAnims(io, SRC, OUT) {
  const cfg = CHARACTER.anims;
  const sources = [];
  for (const f of cfg.files) {
    const path = join(SRC, f);
    if (existsSync(path)) sources.push(await io.read(path));
    else console.warn(`  ! animations: ${path} not found`);
  }
  if (!sources.length) return null;
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('skeleton');
  // Copy the skeleton (names and rest pose) from the first file.
  const nodes = {};
  const copy = (src, parent) => {
    if (src.getMesh()) return;
    const node = doc.createNode(src.getName()).setTranslation(src.getTranslation()).setRotation(src.getRotation()).setScale(src.getScale());
    nodes[src.getName()] = node;
    if (parent) parent.addChild(node);
    else scene.addChild(node);
    for (const child of src.listChildren()) copy(child, node);
  };
  for (const n of sources[0].getRoot().listScenes()[0].listChildren()) copy(n, null);
  const found = new Set();
  for (const src of sources) {
    for (const anim of src.getRoot().listAnimations()) {
      if (!cfg.clips.includes(anim.getName()) || found.has(anim.getName())) continue;
      found.add(anim.getName());
      const out = doc.createAnimation(anim.getName());
      for (const ch of anim.listChannels()) {
        const target = nodes[ch.getTargetNode().getName()];
        const path = ch.getTargetPath();
        // Rotations for every bone; position only for the pelvis (the body's
        // own bone lengths stay); no scale keys.
        if (!target || path === 'scale' || (path === 'translation' && target.getName() !== 'pelvis')) continue;
        const s = ch.getSampler();
        const input = doc.createAccessor().setType('SCALAR').setArray(new Float32Array(s.getInput().getArray())).setBuffer(buffer);
        const output = doc.createAccessor().setType(path === 'rotation' ? 'VEC4' : 'VEC3').setArray(new Float32Array(s.getOutput().getArray())).setBuffer(buffer);
        const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation(s.getInterpolation());
        out.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(target).setTargetPath(path).setSampler(sampler));
      }
    }
  }
  const missing = cfg.clips.filter((c) => !found.has(c));
  if (missing.length) console.warn(`  ! animations not found: ${missing.join(', ')}`);

  const speeds = {};
  for (const f of cfg.rootMotion) {
    const path = join(SRC, f);
    if (!existsSync(path)) continue;
    for (const anim of (await io.read(path)).getRoot().listAnimations()) {
      if (cfg.moving.includes(anim.getName())) speeds[anim.getName()] = +rootSpeed(anim).toFixed(3);
    }
  }
  const out = join(OUT, 'models', 'character_anims.glb');
  await finish(io, doc, out, 16);
  console.log(`  animations: ${found.size} clips, ground speeds ${JSON.stringify(speeds)} → ${out}`);
  return { url: 'models/character_anims.glb', pelvisHeight: +nodes.pelvis.getWorldTranslation()[1].toFixed(4), speeds };
}

/** Build everything; returns the manifest entry (null when the downloads are missing). */
export async function buildCharacter(io, SRC, OUT, credit) {
  const bodies = {};
  for (const [name, cfg] of Object.entries(CHARACTER.bodies)) {
    if (!existsSync(join(SRC, cfg.src))) {
      console.warn(`  ! skipped character body ${name}: ${join(SRC, cfg.src)} not found`);
      continue;
    }
    bodies[name] = await buildBody(io, SRC, OUT, name, cfg);
  }
  if (!Object.keys(bodies).length) return null;
  const anims = await buildAnims(io, SRC, OUT);
  if (!anims) return null;
  const hair = await buildHair(io, SRC, OUT);
  credit(CHARACTER.credits.bodies);
  credit(CHARACTER.credits.anims);
  return { bodies, hair, anims };
}
