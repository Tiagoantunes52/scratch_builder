import * as THREE from 'three';

/** Shared time uniform for wind, water and fire animation. */
export const sharedUniforms = {
  uTime: { value: 0 },
  /**
   * Point the camera looks at (the player's chest). Props between the camera
   * and this point dissolve so the player is never hidden by trees or roofs.
   */
  uOccluderTarget: { value: new THREE.Vector3() },
};

const propMaterials = new Map<number, THREE.MeshStandardMaterial>();

const PROP_VERTEX_HEAD = /* glsl */ `
  #include <common>
  uniform float uTime;
  uniform float uSway;
  varying vec3 vPropWorld;
`;

const PROP_VERTEX_BODY = /* glsl */ `
  #include <begin_vertex>
  if (uSway > 0.0) {
    float swayH = max(transformed.y, 0.0);
    vec2 swayOrigin = vec2(0.0);
    #ifdef USE_INSTANCING
      swayOrigin = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
    #endif
    float swayPhase = uTime * 1.4 + swayOrigin.x * 0.13 + swayOrigin.y * 0.17;
    float swayAmt = uSway * swayH * swayH * 0.006;
    transformed.x += (sin(swayPhase) + 0.35 * sin(swayPhase * 2.7)) * swayAmt;
    transformed.z += cos(swayPhase * 0.8) * swayAmt * 0.6;
  }
  vec4 propWorld = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    propWorld = instanceMatrix * propWorld;
  #endif
  vPropWorld = (modelMatrix * propWorld).xyz;
`;

const PROP_FRAGMENT_HEAD = /* glsl */ `
  #include <common>
  uniform vec3 uOccluderTarget;
  varying vec3 vPropWorld;
  float propBayer(vec2 p) {
    ivec2 q = ivec2(mod(p, 4.0));
    float m[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
    return (m[q.x + q.y * 4] + 0.5) / 16.0;
  }
`;

const PROP_FRAGMENT_BODY = /* glsl */ `
  #include <clipping_planes_fragment>
  {
    vec3 toTarget = uOccluderTarget - cameraPosition;
    float segLen = length(toTarget);
    vec3 rel = vPropWorld - cameraPosition;
    float along = dot(rel, toTarget / max(segLen, 0.001));
    float offLine = length(rel - toTarget / max(segLen, 0.001) * along);
    float occl = (along > 0.0 && along < segLen - 0.9) ? 1.0 - smoothstep(0.9, 1.9, offLine) : 0.0;
    float near = 1.0 - smoothstep(1.0, 2.6, length(rel));
    float fade = max(occl * 0.85, near);
    if (fade > 0.0 && propBayer(gl_FragCoord.xy) < fade) discard;
  }
`;

/**
 * Adds wind sway and see-through dithering to any standard material.
 * `sway` > 0 bends the model with the wind, more towards the top.
 */
export function applyPropShader<T extends THREE.Material>(mat: T, sway: number): T {
  const swayUniform = { value: sway };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uSway = swayUniform;
    shader.uniforms.uOccluderTarget = sharedUniforms.uOccluderTarget;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', PROP_VERTEX_HEAD).replace('#include <begin_vertex>', PROP_VERTEX_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', PROP_FRAGMENT_HEAD)
      .replace('#include <clipping_planes_fragment>', PROP_FRAGMENT_BODY);
  };
  return mat;
}

/**
 * Vertex-coloured, flat-shaded material used by all placeholder models.
 * Every prop dissolves where it would block the view of the player.
 */
export function propMaterial(sway = 0): THREE.MeshStandardMaterial {
  const key = Math.round(sway * 100);
  let mat = propMaterials.get(key);
  if (mat) return mat;
  mat = applyPropShader(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.88,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
    sway,
  );
  propMaterials.set(key, mat);
  return mat;
}

export const ghostMaterials = {
  valid: new THREE.MeshBasicMaterial({ color: 0x7dff9a, transparent: true, opacity: 0.42, depthWrite: false }),
  invalid: new THREE.MeshBasicMaterial({ color: 0xff6a5a, transparent: true, opacity: 0.42, depthWrite: false }),
};
