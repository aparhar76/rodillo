import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  ShaderMaterial,
  type Texture,
  type Vector3,
} from 'three';
import type { Route } from '../route/route';
import { COLOR, SEEN } from './glsl';
import { fenceAt, pieces, sweep, type Strip } from './ribbon';

const SIZE = 90;
function geometry(s: Strip): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(s.pos, 3));
  g.setAttribute('normal', new BufferAttribute(s.nor, 3));
  g.setAttribute('aTan', new BufferAttribute(s.tan, 3));
  g.setAttribute('aRoad', new BufferAttribute(s.road, 3));
  g.setIndex(new BufferAttribute(s.idx, 1));
  g.computeBoundingSphere();
  return g;
}
const VERTEX = /* glsl */ `attribute vec3 aRoad, aTan; varying vec3 vRoad, vWorld, vN, vT;
void main() { vRoad = aRoad; vN = normal; vT = aTan; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

export type Uniforms = {
  uTime: { value: number };
  uNoise: { value: Texture };
  uSky: { value: Texture | null };
  /** Meter of the lap the rider is at. */ uRider: { value: number };
  /** 0 stopped, 1 at full speed. */ uDrive: { value: number };
  uLap: { value: number };
  /** What gets in the way of the drone (`SEEN`). */ uOver: { value: Vector3 };
};

const DECK_VERTEX = VERTEX.replace('attribute', 'attribute vec2 aFence; varying vec2 vFence; attribute').replace('{', '{ vFence = aFence;');
/** The glass roadway: tiles, engraved stars and a rainbow that moves inside. It is translucent, so what is under it shows through. */
const roadMaterial = (u: Uniforms, night: boolean) =>
  new ShaderMaterial({
    defines: night ? { NIGHT: '' } : {},
    side: DoubleSide,
    forceSinglePass: true,
    transparent: true,
    uniforms: u,
    vertexShader: DECK_VERTEX,
    fragmentShader: /* glsl */ `varying vec3 vRoad, vWorld, vN, vT; varying vec2 vFence;
    uniform float uTime, uRider, uDrive, uLap; uniform sampler2D uNoise; uniform samplerCube uSky; ${COLOR}${SEEN}
    /* Rounded five-pointed star. Negative inside. */
    float star(vec2 p, float r) {
      const vec2 a = vec2(0.809017, -0.587785), b = vec2(-0.809017, -0.587785);
      p.x = abs(p.x); p -= 2.0 * max(dot(a, p), 0.0) * a; p -= 2.0 * max(dot(b, p), 0.0) * b; p.x = abs(p.x); p.y -= r;
      vec2 e = 0.46 * vec2(0.587785, 0.809017) - vec2(0.0, 1.0); float h = clamp(dot(p, e) / dot(e, e), 0.0, r);
      return length(p - e * h) * sign(p.y * e.x - p.x * e.y) - 0.035;
    }
    void main() {
      const float TILE = 1.6667;
      float s = vRoad.x, x = vRoad.y, side = gl_FrontFacing ? 1.0 : -1.0;
      vec3 V = normalize(cameraPosition - vWorld), T = normalize(vT), N = normalize(vN) * side, B = cross(T, N);
      float far = distance(cameraPosition, vWorld);
      vec2 q = vec2(s, x + 5.0) / TILE, id = floor(q), f = fract(q) - 0.5, w = max(fwidth(q), 1e-4);
      float blur = max(w.x, w.y), near = 1.0 - smoothstep(0.10, 0.45, blur);
      vec2 e = 0.5 - abs(f); // to the edge of the tile, in tiles
      vec2 ink = 1.0 - smoothstep(vec2(0.012), vec2(0.012) + w * 1.3, e);
      float line = max(ink.x * (1.0 - smoothstep(0.25, 0.7, w.x)), ink.y * (1.0 - smoothstep(0.25, 0.7, w.y)));
      float h1 = hash(mod(id, 3697.0)), h2 = hash(mod(id, 3697.0) + 71.7);
      /* Each tile leans a little and is beveled at the edge: that breaks up the reflection. */
      vec2 lean = (vec2(h1, h2) - 0.5) * 0.030 * near, bevel = sign(f) * smoothstep(0.10, 0.0, e) * 0.16 * near;
      float grade = dot(N, V);
      vec3 n = normalize(N + T * (lean.x - bevel.x) + B * (lean.y - bevel.y));
      float ndv = clamp(dot(n, V), 0.0, 1.0), F = 0.05 + 0.95 * pow(1.0 - ndv, 5.0);
      vec4 mist = texture2D(uNoise, vec2(s, x) / 37.0 + uTime * vec2(-0.012, 0.004));
      float turns = floor(uLap / 130.0 + 0.5);
      float hue = s * turns / uLap + x * 0.052 - uTime * 0.045 + (mist.g - 0.5) * 0.30 + (h1 - 0.5) * 0.10 * near + (1.0 - clamp(grade, 0.0, 1.0)) * 0.14;
      vec3 c = rainbow(hue);
      #ifdef NIGHT
      /* Seven colors in bands across the road, two tiles each, that slide slowly into one another far away. */
      float bands = floor(uLap / (TILE * 14.0) + 0.5) * 7.0, b = s * bands / uLap, soft = clamp(fwidth(b), 0.02, 1.0);
      float at = floor(b) + smoothstep(1.0 - min(1.0, soft * 1.5), 1.0, fract(b));
      c = rainbow(-mix(at, b, smoothstep(0.15, 0.55, soft)) / 7.0 + (mist.g - 0.5) * 0.06) * (0.92 + 0.16 * mist.r);
      c = mix(c, vec3(0.62, 0.55, 0.70), smoothstep(0.6, 2.6, soft));
      #endif
      c = max(mix(vec3(dot(c, vec3(0.3, 0.55, 0.15))), c, 1.16), 0.0) + 0.05 * mist.r;
      float body = mix(1.10, 0.86 + 0.50 * h2, near) + 0.30 * (mist.b - 0.5);
      /* Light under the glass, stronger toward the edges. */
      float edge = smoothstep(2.6, 5.0, abs(x));
      vec3 col = c * (body + 0.55 * edge * edge);
      /* Looking straight down into it the color is deep; along it, it lights up. */
      col *= mix(0.76, 1.08, smoothstep(0.42, 0.90, 1.0 - clamp(grade, 0.0, 1.0)));
      /* Engraved stars, on some tiles. */
      if (h2 > 0.70 && near > 0.0) {
        float a = (floor(h1 * 5.0) - 2.0) * 0.32, d = star(mat2(cos(a), -sin(a), sin(a), cos(a)) * f.yx, 0.31);
        float rim = 1.0 - smoothstep(0.0, 0.020 + blur, abs(d)), fill = 1.0 - smoothstep(0.0, blur + 0.004, d);
        float pulse = 0.65 + 0.35 * sin(uTime * 1.7 + h1 * 30.0);
        col += (rainbow(hue + 0.12) * 0.5 + 0.5) * (fill * 0.22 + rim * 0.55) * pulse * near;
      }
      col += (c * 0.6 + 0.5) * line * 0.62;
      /* The tiles light up under the wheels and take a while to go out. */
      float behind = mod(uRider - (id.x + 0.5) * TILE + uLap * 0.5, uLap) - uLap * 0.5;
      float away = (x - 1.0) / (0.9 + 0.10 * max(behind, 0.0)), lit = smoothstep(-1.2, 0.4, behind) * exp(-max(behind, 0.0) / (2.0 + 15.0 * uDrive)) * exp(-away * away) * uDrive;
      col += (c * 1.05 + 0.10) * lit * (0.75 + 0.5 * h1);
      /* A pulse of light runs along the whole road. */
      float wave = fract(s / 170.0 - uTime * 0.16); col += c * (exp(-wave * 16.0) + exp(-(1.0 - wave) * 60.0)) * 0.55;
      /* Reflection of the sky, blurred, and the sun. */
      vec3 R = reflect(-V, n);
      col = mix(col, textureCube(uSky, R, 0.8).rgb * 1.7, F * 0.80);
      /* The stars of the fence: a pool of gold under each, and their reflection. Each is a disc that faces the rider, and the ray may meet any of the three nearest. */
      if (vFence.y > 0.01 && side > 0.0 && far < 60.0 && abs(x) > 1.6) {
        const vec3 GOLD = vec3(1.50, 1.02, 0.10);
        float on = vFence.y * (1.0 - smoothstep(30.0, 60.0, far)), out1 = sign(x), u0 = (fract(vFence.x) - 0.5) * 1.9, e0 = (abs(x) - 5.0) / 0.6;
        col = mix(col, GOLD, exp(-e0 * e0 - u0 * u0 * 3.5) * 0.30 * on);
        vec3 M = reflect(-V, N);
        vec3 ray = vec3(dot(M, T), dot(M, B) * out1, dot(M, N));
        vec2 face = vec2(-0.905, -0.426), wide = vec2(0.426, -0.905); // ahead and outward: what the star looks at, and its width
        float mid = floor(vFence.x + ray.x * (5.16 - abs(x)) / max(ray.y, 0.05) / 1.9), there = 0.0;
        for (int i = -1; i < 2; i++) {
          float k = mid + float(i), big = 1.0 - step(0.5, abs(mod(k, 4.0) - 2.0));
          vec2 to = vec2((k + 0.5 - vFence.x) * 1.9, 5.16 - abs(x));
          float t = dot(to, face) / min(dot(ray.xy, face), -1e-3), h = ray.z * t;
          vec2 z = vec2(dot(ray.xy * t - to, wide), h - mix(0.74, 0.86, big)) / mix(1.0, 1.3, big);
          float soft = 0.02 + 0.05 * max(h, 0.0) + blur * 0.2;
          there = max(there, (1.0 - smoothstep(-soft, soft, star(z, 0.44))) * step(0.0, t) * (1.0 - 0.75 * smoothstep(0.2, 1.4, h)));
        }
        there *= (0.68 + 0.26 * F) * on; col = mix(col, GOLD, there); col.b *= 1.0 - 0.75 * there;
      }
      col += vec3(1.0, 0.88, 0.72) * pow(max(dot(R, STAR), 0.0), 220.0) * 3.5 * step(0.0, side);
      /* Sparkles that come and go with the angle, like cut ice. */
      if (far < 46.0) {
        vec2 g = vec2(s, x) / 0.42, gi = floor(g), gf = fract(g) - 0.5; float r = hash(mod(gi, 4099.0) + 13.1);
        vec2 o = (vec2(hash(gi + 3.3), hash(gi + 9.9)) - 0.5) * 0.6; vec2 p = abs(gf - o);
        float on = pow(max(0.0, sin(r * 90.0 + uTime * (0.8 + r) + dot(V, T) * 55.0 + dot(V, B) * 40.0)), 24.0) * step(0.80, r);
        float shape = exp(-dot(p, p) * 240.0) + 0.6 * max(exp(-p.x * 60.0 - p.y * 9.0), exp(-p.y * 60.0 - p.x * 9.0));
        col += vec3(1.0, 0.97, 0.92) * on * shape * (1.0 - smoothstep(18.0, 46.0, far)) * 3.0;
      }
      /* Start line. */
      float first = mod(s + 1.6667, uLap);
      if (first < 3.3334) { vec2 k = floor(vec2(first, x + 5.0) / 0.83335); col = mix(vec3(0.01, 0.01, 0.04), vec3(2.6), mod(k.x + k.y, 2.0)) + c * 0.06; }
      float alpha = clamp(mix(first < 3.3334 ? 0.95 : 0.76, 0.97, F) + 0.30 * line * near + 0.22 * edge + lit * 0.2 + smoothstep(60.0, 260.0, far) * 0.18, 0.0, 1.0);
      if (side < 0.0) { col *= 0.55; alpha = min(alpha, 0.80); }
      gl_FragColor = vec4(finish(col), alpha * seen(vWorld));
      #include <colorspace_fragment>
    }`,
  });

/** Light tubes at the edges. Plain light: they carry their own color. */
const tubeMaterial = (u: Uniforms) =>
  new ShaderMaterial({
    uniforms: u,
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `varying vec3 vRoad, vWorld, vN, vT; uniform float uTime, uLap; ${COLOR}${SEEN}
    void main() {
      if (seen(vWorld) < 0.6) discard;
      float k = max(dot(normalize(vN), normalize(cameraPosition - vWorld)), 0.0), turns = floor(uLap / 65.0 + 0.5);
      vec3 c = rainbow(vRoad.x * turns / uLap - uTime * 0.18 + (vRoad.y > 0.0 ? 0.0 : 0.5));
      float run = exp(-fract(vRoad.x / 24.0 - uTime * 0.9) * 7.0); run *= exp(-distance(cameraPosition, vWorld) / 220.0);
      gl_FragColor = vec4(finish(mix(c * 1.1, c * 0.5 + 1.1, smoothstep(0.35, 1.0, k)) * (0.85 + 1.1 * run)), 1.0);
      #include <colorspace_fragment>
    }`,
  });
/** What a bloom pass would do, only where there is something that glows: a strip that always faces the camera. */
const haloMaterial = (u: Uniforms) =>
  new ShaderMaterial({
    side: DoubleSide,
    forceSinglePass: true,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: u,
    vertexShader: /* glsl */ `attribute vec3 aRoad, aTan; varying vec2 vS; varying float vK; varying vec3 vWorld;
    void main() {
      vec3 w = (modelMatrix * vec4(position, 1.0)).xyz; vWorld = w; vec3 v = cameraPosition - w; float d = length(v);
      vec3 o = cross(aTan, v / d); float l = length(o);
      vS = vec2(aRoad.x, aRoad.z * 2.0 - 1.0); vK = smoothstep(0.02, 0.25, l) * smoothstep(3.0, 16.0, d) * mix(0.30, 1.0, exp(-d / 160.0)) * (aRoad.y > 0.0 ? 1.0 : -1.0);
      gl_Position = projectionMatrix * viewMatrix * vec4(w + o / max(l, 1e-3) * vS.y * (0.75 + d * 0.006), 1.0);
    }`,
    fragmentShader: /* glsl */ `varying vec2 vS; varying float vK; varying vec3 vWorld; uniform float uTime, uLap; ${COLOR}${SEEN}
    void main() {
      float turns = floor(uLap / 65.0 + 0.5), a = exp(-vS.y * vS.y * 5.5) - 0.004;
      vec3 c = rainbow(vS.x * turns / uLap - uTime * 0.18 + (vK > 0.0 ? 0.0 : 0.5));
      float run = exp(-fract(vS.x / 24.0 - uTime * 0.9) * 7.0);
      gl_FragColor = vec4(c * max(a, 0.0) * abs(vK) * (0.30 + 0.55 * run) * seen(vWorld), 1.0);
      #include <colorspace_fragment>
    }`,
  });

const tube =
  (side: -1 | 1, y: number, r: number, faces = 7) =>
  (half: number) =>
    Array.from({ length: faces + 1 }, (_, i) => {
      const a = (-i / faces) * Math.PI * 2,
        c = Math.cos(a),
        s = Math.sin(a);
      return [side * (half + 0.16) + c * r, y + s * r, c, s] as const;
    });
/** Two points on the same line: the shader opens them toward the camera. */
const seam = (side: -1 | 1, y: number) => (half: number) => [0, 1].map(() => [side * (half + 0.16), y, 0, 1] as const);
/** Flat in the middle and slightly raised at the edges, like a gutter of light. */
const deck = (half: number) =>
  [-1, -0.95, -0.88, -0.7, -0.35, 0, 0.35, 0.7, 0.88, 0.95, 1].map((k) => {
    const x = k * half,
      o = Math.max(0, Math.abs(x) - 0.84 * half) / (0.16 * half),
      n = (-Math.sign(x) * o * 0.4 * 2) / (0.16 * half);
    return [x, 0.2 * o * o, n / Math.hypot(1, n), 1 / Math.hypot(1, n)] as const;
  });

export function createRoad(route: Route, u: Uniforms) {
  const group = new Group(),
    lap = route.world!.lap,
    glass = roadMaterial(u, route.world!.look === 'night'),
    light = tubeMaterial(u),
    halo = haloMaterial(u);
  group.name = 'road';
  const add = (s: Strip, m: ShaderMaterial, name: string, order = 0) => {
    const o = new Mesh(geometry(s), m);
    o.position.set(...s.at);
    o.name = name;
    o.renderOrder = order;
    o.matrixAutoUpdate = false;
    o.updateMatrix();
    group.add(o);
    return o;
  };
  for (const [a, b] of pieces(0, lap, SIZE)) {
    const s = sweep(route, a, b, 2, deck),
      fence = new Float32Array((s.road.length / 3) * 2);
    for (let i = 0; i < fence.length; i += 2) fence.set(fenceAt(route.world!.rails, s.road[(i / 2) * 3]!), i);
    add(s, glass, 'deck').geometry.setAttribute('aFence', new BufferAttribute(fence, 2));
  }
  const high = route.world!.rails.filter((r) => r.kind === 'neon');
  for (const side of [-1, 1] as const) {
    for (const [a, b] of pieces(0, lap, SIZE * 3)) {
      add(sweep(route, a, b, 3, tube(side, 0.16, 0.12)), light, 'tube');
      add(sweep(route, a, b, 3, seam(side, 0.16)), halo, 'halo', 2);
    }
    for (const r of high)
      for (const [a, b] of pieces(r.start, r.until, SIZE * 3)) {
        add(sweep(route, a, b, 3, tube(side, 0.82, 0.055, 6)), light, 'tube');
      }
  }
  return {
    group,
    closeUp() {
      group.children.forEach((o) => (o as Mesh).geometry.dispose());
      glass.dispose();
      light.dispose();
      halo.dispose();
    },
  };
}
