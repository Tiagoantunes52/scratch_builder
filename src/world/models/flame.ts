import * as THREE from 'three';
import { drawAsOverlay } from '../../core/layers';
import { sharedUniforms } from '../materials';

const vertexShader = /* glsl */ `
  uniform vec2 uSize;
  varying vec2 vUv;
  varying float vSeed;
  void main() {
    vUv = uv;
    vec4 origin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vSeed = fract(origin.x * 0.37 + origin.z * 0.73) * 10.0;
    // Upright, turned to the camera. Object scale still works (it flickers).
    vec3 toCamera = cameraPosition - origin.xyz;
    vec3 side = normalize(vec3(toCamera.z, 0.0, -toCamera.x));
    float tall = length(modelMatrix[1].xyz);
    vec3 world = origin.xyz + side * position.x * uSize.x + vec3(0.0, (position.y + 0.5) * uSize.y * tall, 0.0);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying float vSeed;
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  void main() {
    float y = vUv.y;
    float t = uTime + vSeed;
    // Rising turbulence, stronger towards the tips.
    float n = noise(vec2(vUv.x * 4.0, y * 3.0 - t * 2.3)) * 0.65 + noise(vec2(vUv.x * 9.0, y * 6.0 - t * 4.1)) * 0.35;
    float x = (vUv.x - 0.5) * 2.0 + (n - 0.5) * 0.9 * y;
    float width = 0.62 * sqrt(smoothstep(0.0, 0.12, y)) * (1.0 - y * 0.85);
    float body = 1.0 - smoothstep(width * 0.35, width, abs(x));
    float heat = body * smoothstep(0.3, 1.15, n + (1.0 - y) * 0.6 - y * 0.15);
    vec3 col = mix(vec3(0.75, 0.07, 0.005), vec3(1.5, 0.42, 0.03), smoothstep(0.1, 0.5, heat));
    col = mix(col, vec3(2.1, 1.15, 0.28), smoothstep(0.5, 1.0, heat));
    float alpha = smoothstep(0.02, 0.45, heat);
    // Sparks carried up past the flame.
    vec2 cell = vec2(vUv.x * 14.0, y * 10.0 - t * 1.6);
    vec2 id = floor(cell);
    vec2 at = fract(cell) - 0.5 - (vec2(hash(id + 3.1), hash(id + 7.7)) - 0.5) * 0.6;
    float spark = step(0.93, hash(id)) * smoothstep(0.12, 0.02, length(at)) * (1.0 - y) * smoothstep(0.95, 0.4, abs(vUv.x - 0.5) * 2.0);
    // Premultiplied; the low alpha lets the flame glow over what's behind it.
    gl_FragColor = vec4(col * alpha + vec3(4.0, 1.3, 0.2) * spark, alpha * 0.6);
  }
`;

let material: THREE.ShaderMaterial | null = null;

/** A camera-facing flame, `width` × `height` metres, standing on its origin. Linear HDR colours. */
export function createFlame(width: number, height: number): THREE.Mesh {
  material ??= new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uTime: sharedUniforms.uTime, uSize: { value: new THREE.Vector2(width, height) } },
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.renderOrder = 2; // after the water
  mesh.frustumCulled = false;
  mesh.userData.effect = true;
  return drawAsOverlay(mesh);
}
