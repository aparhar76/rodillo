import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  LatheGeometry,
  LOD,
  Matrix4,
  Mesh,
  type Object3D,
  OctahedronGeometry,
  PlaneGeometry,
  Points,
  Quaternion,
  ShaderMaterial,
  TorusGeometry,
  Vector2,
  Vector3,
} from 'three';
import type { Route } from '../route/route';
import { COLOR, SEEN } from './glsl';
import { along, frameAt, type Frame, starCount } from './ribbon';
import { createNeon } from './neon';
import type { Uniforms } from './road';

export const VERTEX = /* glsl */ `varying vec3 vWorld, vN, vLocal; varying vec3 vTint;
#ifdef USE_INSTANCING
attribute vec3 aTint;
#endif
void main() {
  vec4 q = vec4(position, 1.0); vec3 n = normal; vLocal = position; vTint = vec3(1.0);
  #ifdef USE_INSTANCING
    q = instanceMatrix * q; n = mat3(instanceMatrix) * n; vTint = aTint;
  #endif
  vec4 w = modelMatrix * q; vWorld = w.xyz; vN = mat3(modelMatrix) * n; gl_Position = projectionMatrix * viewMatrix * w;
}`;
/** Polished metal that reflects the sky, with some light of its own so it stands out against the black. */
const metal = (u: Uniforms, color: number, glow: number) =>
  new ShaderMaterial({
    uniforms: { ...u, uColor: { value: new Color(color) }, uGlow: { value: glow } },
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `varying vec3 vWorld, vN, vLocal, vTint; uniform vec3 uColor; uniform float uGlow; uniform samplerCube uSky; ${COLOR}${SEEN}
    void main() {
      if (seen(vWorld) < 0.6) discard;
      vec3 V = normalize(cameraPosition - vWorld), N = normalize(vN), R = reflect(-V, N); float k = clamp(dot(N, V), 0.0, 1.0), F = pow(1.0 - k, 4.0);
      vec3 c = uColor * vTint;
      vec3 col = c * (0.10 + 0.75 * max(dot(N, STAR), 0.0) + uGlow * (0.35 + 0.65 * k)) + textureCube(uSky, R, 1.0).rgb * c * mix(1.6, 2.4, F) + vec3(1.0, 0.92, 0.8) * pow(max(dot(R, STAR), 0.0), 60.0) * 1.8;
      gl_FragColor = vec4(finish(col), 1.0);
      #include <colorspace_fragment>
    }`,
  });
/** Shiny yellow candy, brighter than any metal. With `face`, it smiles on both sides; a `bottle` has a pale cap. */
export const candy = (u: Uniforms, face: boolean, bottle = false) =>
  new ShaderMaterial({
    uniforms: u,
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `varying vec3 vWorld, vN, vLocal, vTint; uniform samplerCube uSky; ${COLOR}${SEEN}
    void main() {
      if (seen(vWorld) < 0.6) discard;
      vec3 V = normalize(cameraPosition - vWorld), N = normalize(vN), R = reflect(-V, N); float k = clamp(dot(N, V), 0.0, 1.0), F = pow(1.0 - k, 3.0);
      float light = 0.5 + 0.5 * dot(N, STAR), shade = clamp(0.30 + 0.45 * light + 0.35 * N.y * 0.5 + 0.25 * k, 0.0, 1.0);
      vec3 c = mix(vec3(1.0, 0.36, 0.01), vec3(1.0, 0.80, 0.07), smoothstep(0.15, 0.75, shade)) * vTint;
      ${bottle ? 'c = mix(c, vec3(1.0, 0.93, 0.80) * (0.55 + 0.45 * shade), smoothstep(0.278, 0.284, vLocal.y)); c = mix(c, vec3(1.0, 0.25, 0.42), smoothstep(0.392, 0.398, vLocal.y));' : ''}
      vec3 col = c * (0.68 + 0.50 * shade) + textureCube(uSky, R, 1.5).rgb * (0.04 + 0.45 * F);
      col += vec3(1.0, 0.97, 0.88) * (pow(max(dot(R, STAR), 0.0), 60.0) * 1.5 + smoothstep(0.93, 0.97, dot(R, normalize(vec3(0.25, 1.0, 0.0) + V * 0.9))) * 0.55);
      ${
        face
          ? /* glsl */ `vec2 q = vec2(abs(vLocal.x), vLocal.y + ${bottle ? '0.17' : '0.02'}); float front = smoothstep(0.03, 0.05, abs(vLocal.z));
      float eye = 1.0 - smoothstep(0.013, 0.023, abs(length((q - vec2(0.115, 0.012)) * vec2(1.0, 1.15)) - 0.046)); eye *= smoothstep(-0.004, 0.012, q.y - 0.012);
      float mouth = (1.0 - smoothstep(0.012, 0.021, abs(length(q - vec2(0.0, -0.035)) - 0.050))) * smoothstep(0.004, -0.012, q.y + 0.045);
      float cheek = 1.0 - smoothstep(0.022, 0.050, length((q - vec2(0.185, -0.055)) * vec2(0.85, 1.2)));
      col = mix(col, vec3(1.6, 0.42, 0.55), cheek * 0.8 * front); col = mix(col, vec3(0.10, 0.04, 0.02), max(eye, mouth) * front);`
          : ''
      }
      gl_FragColor = vec4(finish(col), 1.0);
      #include <colorspace_fragment>
    }`,
  });
/** Dirty ice, lit from inside through its cracks. */
const ice = (u: Uniforms) =>
  new ShaderMaterial({
    uniforms: u,
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `varying vec3 vWorld, vN, vLocal, vTint; uniform sampler2D uNoise; uniform float uTime; uniform samplerCube uSky; ${COLOR}
    void main() {
      vec3 V = normalize(cameraPosition - vWorld), N = normalize(cross(dFdx(vWorld), dFdy(vWorld))); if (dot(N, V) < 0.0) N = -N;
      vec3 q = vLocal * 1.0; vec4 a = texture2D(uNoise, q.xy * 0.21 + q.z * vec2(0.13, -0.17)), b = texture2D(uNoise, q.zy * 0.63 + q.x * vec2(-0.31, 0.23));
      float k = clamp(dot(N, V), 0.0, 1.0), F = pow(1.0 - k, 3.0), crack = 1.0 - smoothstep(0.0, 0.055, abs(a.g * 0.6 + b.g * 0.4 - 0.5)), deep = smoothstep(0.35, 0.7, b.r);
      vec3 c = mix(vec3(0.03, 0.08, 0.26), vec3(0.34, 0.62, 1.0), a.r * 0.5 + deep * 0.45) * vTint;
      vec3 col = c * (0.10 + 0.85 * max(dot(N, STAR), 0.0)) + textureCube(uSky, reflect(-V, N), 2.0).rgb * vec3(0.45, 0.75, 1.0) * (0.22 + 1.3 * F);
      col += rainbow(vWorld.y * 0.012 + a.g + uTime * 0.03) * crack * (0.55 + 0.35 * sin(uTime * 0.8 + a.r * 20.0)) * 1.3 + vec3(0.10, 0.35, 0.85) * F * 0.7;
      gl_FragColor = vec4(finish(col), 1.0);
      #include <colorspace_fragment>
    }`,
  });
/** A soft disc of light that faces the camera. */
const glow = (u: Uniforms, color: number, strength: number) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { ...u, uColor: { value: new Color(color) }, uGlow: { value: strength } },
    vertexShader: /* glsl */ `varying vec2 vQ; void main() { vQ = position.xy; vec4 c = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); c.xy += position.xy * length(modelMatrix[0].xyz); gl_Position = projectionMatrix * c; }`,
    fragmentShader: /* glsl */ `varying vec2 vQ; uniform vec3 uColor; uniform float uGlow;
    void main() { float r = length(vQ) * 2.0; gl_FragColor = vec4(uColor * uGlow * (exp(-r * r * 5.0) - 0.0067), 1.0);
      #include <colorspace_fragment>
    }`,
  });
/** Veils of dust that stream away from the comet. */
const veil = (u: Uniforms) =>
  new ShaderMaterial({
    side: DoubleSide,
    forceSinglePass: true,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: u,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `varying vec2 vUv; uniform sampler2D uNoise; uniform float uTime; ${COLOR}
    void main() {
      float x = vUv.x, y = abs(vUv.y - 0.5) * 2.0, wide = 0.12 + 0.88 * sqrt(x);
      float threads = texture2D(uNoise, vec2(x * 1.6 - uTime * 0.012, vUv.y * 0.9 / wide)).b * 0.6 + texture2D(uNoise, vec2(x * 3.1 - uTime * 0.03, vUv.y * 1.9 / wide)).b * 0.4;
      float a = smoothstep(1.0, 0.1, y / wide) * pow(clamp(1.0 - x, 0.0, 1.0), 1.6) * smoothstep(0.0, 0.03, x) * smoothstep(0.30, 0.85, threads);
      gl_FragColor = vec4(mix(vec3(0.35, 0.70, 1.0), rainbow(vUv.y * 1.2 + x * 0.4), 0.55) * a * 0.10, 1.0);
      #include <colorspace_fragment>
    }`,
  });

/** Outline of a plump five-pointed star, one meter tall, with about `n` points per arm: thin arms fattened by a round brush, so the tips are circles. */
function starOutline(n: number): [number, number][] {
  const BRUSH = 0.125,
    TIP = 0.5 - BRUSH,
    nx = 0.95,
    ny = Math.sqrt(1 - nx * nx), // across the side of an arm
    turn = Math.atan2(nx, ny),
    notch = (ny * TIP + BRUSH) / (nx * Math.sin(Math.PI / 5) + ny * Math.cos(Math.PI / 5)),
    arc = Math.ceil(n * 0.65),
    bend = n - arc,
    out: [number, number][] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5,
      put = (x: number, y: number) => out.push([x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]),
      // Counterclockwise: this arm's tip, then the notch on its left.
      from = [-BRUSH * nx, TIP + BRUSH * ny] as const,
      mid = [-notch * Math.sin(Math.PI / 5), notch * Math.cos(Math.PI / 5)] as const,
      c = Math.cos(Math.PI * 0.4),
      z = Math.sin(Math.PI * 0.4),
      to = [-from[0] * c - from[1] * z, -from[0] * z + from[1] * c] as const;
    for (let k = 0; k < arc; k++) {
      const b = turn * (1 - (2 * k) / (arc - 1));
      put(BRUSH * Math.sin(b), TIP + BRUSH * Math.cos(b));
    }
    for (let k = 1; k <= bend; k++) {
      const t = k / (bend + 1),
        q = (o: 0 | 1) => (1 - t) ** 2 * from[o] + 2 * t * (1 - t) * mid[o] + t * t * to[o];
      put(q(0), q(1));
    }
  }
  return out;
}
/** The star, inflated like a cushion: `depth` from the middle to its belly. */
export function starGeometry(depth: number, n = 9, rings = 3): BufferGeometry {
  const o = starOutline(n),
    pos: number[] = [0, 0, depth],
    idx: number[] = [],
    all = rings * 2 - 1;
  for (let r = 1; r <= all; r++) {
    const a = (r / (all + 1)) * Math.PI,
      k = Math.sin(a) ** 0.8;
    for (const [x, y] of o) pos.push(x * k, y * k, depth * Math.cos(a));
  }
  pos.push(0, 0, -depth);
  const last = pos.length / 3 - 1,
    m = o.length;
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    idx.push(0, 1 + i, 1 + j, last, last - m + j, last - m + i);
    for (let r = 0; r < all - 1; r++) {
      const a = 1 + r * m;
      idx.push(a + i, a + m + i, a + j, a + j, a + m + i, a + m + j);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
/** A cycling bottle, one meter tall: waist to grip it, shoulders, cap and spout. */
export const bottleGeometry = (faces: number) =>
  new LatheGeometry(
    (
      [
        [0.001, -0.5],
        [0.19, -0.5],
        [0.245, -0.47],
        [0.26, -0.41],
        [0.26, 0.02],
        [0.245, 0.06],
        [0.215, 0.09],
        [0.215, 0.13],
        [0.245, 0.16],
        [0.255, 0.2],
        [0.235, 0.255],
        [0.2, 0.28],
        [0.215, 0.285],
        [0.215, 0.34],
        [0.17, 0.38],
        [0.085, 0.395],
        [0.075, 0.45],
        [0.09, 0.46],
        [0.085, 0.49],
        [0.05, 0.5],
        [0.001, 0.5],
      ] as const
    ).map(([x, y]) => new Vector2(x, y)),
    faces,
  );
const UP = new Vector3(0, 1, 0);
/** Matrix that stands something on the road, facing whoever arrives. */
export const stand = (f: Frame, x: number, y: number, scale: number, spin = 0) => {
  const m = new Matrix4().makeBasis(new Vector3(...f.right), new Vector3(...f.up), new Vector3(...f.ahead).negate());
  return m
    .setPosition(...along(f, x, y))
    .multiply(new Matrix4().makeRotationAxis(UP, spin))
    .scale(new Vector3(scale, scale, scale));
};

/** A split block of ice: a ball cut by a handful of planes. */
function shard(random: () => number): BufferGeometry {
  const g = new IcosahedronGeometry(1, 2),
    a = g.getAttribute('position') as BufferAttribute,
    v = new Vector3(),
    cuts = Array.from({ length: 11 }, () => ({
      d: new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize(),
      h: 0.45 + 0.35 * random(),
    }));
  for (let i = 0; i < a.count; i++) {
    v.fromBufferAttribute(a, i);
    for (const c of cuts) {
      const over = v.dot(c.d) - c.h;
      if (over > 0) v.addScaledVector(c.d, -over);
    }
    a.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

export function createProps(route: Route, u: Uniforms, random: () => number) {
  const group = new Group(),
    trash: { dispose(): void }[] = [],
    keep = <T extends { dispose(): void }>(x: T): T => (trash.push(x), x),
    world = route.world!,
    gold = keep(metal(u, 0xffb52e, 0.5)),
    silver = keep(metal(u, 0xb9c8ff, 0.18)),
    rock = keep(ice(u)),
    spinning: { o: Object3D; speed: number }[] = [];
  group.name = 'props';
  const many = (
    g: BufferGeometry,
    m: ShaderMaterial,
    items: Matrix4[],
    name: string,
    tint: (i: number) => Color = () => new Color(1, 1, 1),
  ) => {
    // In groups along the road, so that what is out of view is not drawn.
    const EACH = 90;
    for (let i = 0; i < items.length; i += EACH) {
      const part = items.slice(i, i + EACH),
        q = keep(g.clone()),
        o = new InstancedMesh(q, m, part.length);
      q.setAttribute('aTint', new InstancedBufferAttribute(Float32Array.from(part.flatMap((_, k) => tint(i + k).toArray())), 3));
      part.forEach((x, k) => o.setMatrixAt(k, x));
      o.computeBoundingSphere();
      o.name = name;
      group.add(o);
      trash.push(o);
    }
  };
  /** The same for round things close to the road: from afar a simpler shape does. */
  const fence = (near: BufferGeometry, far: BufferGeometry, m: ShaderMaterial, items: Matrix4[], name: string) => {
    const EACH = 45,
      SIMPLE = 110;
    for (let i = 0; i < items.length; i += EACH) {
      const part = items.slice(i, i + EACH),
        center = part.reduce((c, x) => c.add(new Vector3().setFromMatrixPosition(x)), new Vector3()).divideScalar(part.length),
        lod = new LOD(),
        back = new Matrix4().makeTranslation(-center.x, -center.y, -center.z);
      for (const [g, from] of [
        [near, 0],
        [far, SIMPLE],
      ] as const) {
        const q = keep(g.clone()),
          o = new InstancedMesh(q, m, part.length);
        q.setAttribute('aTint', new InstancedBufferAttribute(new Float32Array(part.length * 3).fill(1), 3));
        part.forEach((x, k) => o.setMatrixAt(k, back.clone().multiply(x)));
        o.computeBoundingSphere();
        o.name = name;
        lod.addLevel(o, from);
        trash.push(o);
      }
      lod.position.copy(center);
      group.add(lod);
    }
  };
  // Rails: a fence of stars, or a tube on slender posts.
  const posts: Matrix4[] = [],
    far = keep(starGeometry(0.21, 5, 1)),
    star = keep(starGeometry(0.21)),
    round = keep(starGeometry(0.21, 14, 4)),
    plain = keep(candy(u, false)),
    smiling = keep(candy(u, true));
  for (const r of world.rails) {
    // Each stretch on its own: a group with stars from two of them would have its center far from both.
    const stars: Matrix4[] = [],
      faces: Matrix4[] = [];
    const n = r.kind === 'stars' ? starCount(r) : Math.round((r.until - r.start) / 6);
    for (let i = 0; i < n; i++) {
      const f = frameAt(route, r.start + ((i + 0.5) * (r.until - r.start)) / n);
      for (const s of [-1, 1])
        if (r.kind === 'stars' && i % 4 === 2) faces.push(stand(f, s * (f.half + 0.16), 0.86, 1.3, s * -Math.PI * 0.2));
        else if (r.kind === 'stars') stars.push(stand(f, s * (f.half + 0.16), 0.74, 1, s * -Math.PI * 0.36));
        else posts.push(stand(f, s * (f.half + 0.16), 0.48, 1));
    }
    fence(star, far, plain, stars, 'stars');
    fence(round, far, smiling, faces, 'faces');
  }
  many(keep(new CylinderGeometry(0.028, 0.04, 0.68, 6)), silver, posts, 'posts');

  // Rings to ride through, each with its crown of crystals.
  const hoop = keep(new TorusGeometry(8.6, 0.3, 14, 72)),
    inner = keep(new TorusGeometry(7.9, 0.09, 8, 72)),
    crystal = keep(new OctahedronGeometry(0.9, 0)),
    beam = keep(
      new ShaderMaterial({
        uniforms: u,
        vertexShader: VERTEX,
        fragmentShader: `varying vec3 vWorld, vN, vLocal, vTint; uniform float uTime; ${COLOR}
        void main() { vec3 c = rainbow(atan(vLocal.y, vLocal.x) / 6.28318 * 2.0 + uTime * 0.25); gl_FragColor = vec4(finish(c * 1.5 + 0.35), 1.0);
          #include <colorspace_fragment>
        }`,
      }),
    ),
    aura = keep(
      new ShaderMaterial({
        side: DoubleSide,
        forceSinglePass: true,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: u,
        vertexShader: VERTEX,
        fragmentShader: `varying vec3 vWorld, vN, vLocal, vTint; uniform float uTime; ${COLOR}
        void main() { float r = length(vLocal.xy), e = (r - 8.1) / 0.95, a = exp(-e * e); vec3 c = rainbow(atan(vLocal.y, vLocal.x) / 6.28318 * 2.0 + uTime * 0.25);
          gl_FragColor = vec4(c * a * 0.42 * smoothstep(1.5, 9.0, distance(cameraPosition, vWorld)), 1.0);
          #include <colorspace_fragment>
        }`,
      }),
    ),
    plane = keep(new PlaneGeometry(1, 1));
  for (const q of world.gates) {
    const g = new Group(),
      f = frameAt(route, q.m);
    g.applyMatrix4(stand(f, 0, q.kind === 'start' ? 3.6 : 3.1, q.kind === 'start' ? 1.15 : 1));
    g.add(new Mesh(hoop, gold));
    const spin = new Mesh(inner, beam);
    g.add(spin);
    const crown = new Group();
    g.add(crown);
    spinning.push({ o: crown, speed: 0.22 });
    for (let i = 0; i < 5; i++) {
      const a = Math.PI / 2 + (i / 5) * Math.PI * 2,
        o = new Mesh(crystal, rock);
      o.position.set(Math.cos(a) * 9.7, Math.sin(a) * 9.7, 0);
      o.rotation.z = a - Math.PI / 2;
      o.scale.set(0.62, 1.7, 0.62);
      crown.add(o);
    }
    const h = new Mesh(plane, aura);
    h.geometry = keep(new PlaneGeometry(22, 22));
    h.renderOrder = 3;
    g.add(h);
    g.name = 'gate';
    group.add(g);
  }

  // Bodies: the comet, or a great star.
  for (const b of world.bodies) {
    const p = new Vector3(...b.p);
    if (b.kind === 'star') {
      const o = new Mesh(keep(starGeometry(0.21, 40, 14)), keep(candy(u, true)));
      o.scale.setScalar(b.r * 2);
      o.position.copy(p);
      // Whoever goes around it always sees its face, with a little sway.
      o.onBeforeRender = (_r, _s, camera) => {
        const c = camera.matrixWorld.elements;
        o.rotation.y = Math.atan2(c[12]! - p.x, c[14]! - p.z) + 0.35 * Math.sin(u.uTime.value * 0.9);
        o.updateMatrixWorld();
      };
      o.name = 'star';
      group.add(o);
    } else if (b.kind === 'neon') {
      const o = createNeon(b.figure ?? '', b.r, u);
      o.position.copy(p);
      group.add(o);
      keep(o.geometry);
      keep(o.material);
    } else if (b.kind === 'comet') {
      const g = keep(new IcosahedronGeometry(1, 14)),
        a = g.getAttribute('position') as BufferAttribute,
        v = new Vector3(),
        lumps = Array.from({ length: 26 }, () => ({
          d: new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize(),
          h: (random() - 0.45) * 0.5,
          w: 4 + random() * 16,
        }));
      for (let i = 0; i < a.count; i++) {
        v.fromBufferAttribute(a, i).normalize();
        let h = 1;
        for (const l of lumps) h += l.h * Math.exp((v.dot(l.d) - 1) * l.w);
        // Facets: the height goes in steps, like split ice.
        h = 0.82 + Math.round((h - 0.82) * 9) / 9 + (h - 1) * 0.35;
        a.setXYZ(i, v.x * h * 0.86, v.y * h * 1.25, v.z * h * 0.86);
      }
      const o = new Mesh(g, rock);
      o.scale.setScalar(b.r);
      o.position.copy(p);
      o.name = 'comet';
      group.add(o);
      spinning.push({ o, speed: 0 });
      o.userData.turn = 0.02;
      const spikes: Matrix4[] = [];
      for (let i = 0; i < 46; i++) {
        const d = new Vector3(random() - 0.5, (random() - 0.5) * 1.3, random() - 0.5).normalize(),
          k = b.r * (0.09 + 0.16 * random() ** 2),
          at = p.clone().addScaledVector(new Vector3(d.x * 0.88, d.y * 1.22, d.z * 0.88), b.r * 0.98);
        spikes.push(new Matrix4().compose(at, new Quaternion().setFromUnitVectors(UP, d), new Vector3(k * 0.42, k * 1.7, k * 0.42)));
      }
      many(keep(new OctahedronGeometry(1, 0)), rock, spikes, 'crystals', () => new Color(0.8 + random() * 0.5, 1, 1.3));
      const halo = new Mesh(plane, keep(glow(u, 0x4c8dff, 0.42)));
      halo.position.copy(p);
      halo.scale.setScalar(b.r * 6.4);
      halo.renderOrder = -4; // before the road: over it, these planes would cut it with a straight line
      group.add(halo);
      const thread = keep(veil(u)),
        sheet = keep(new PlaneGeometry(1500, 210, 1, 1));
      for (const [tilt, y] of [
        [0.5, 0],
        [-0.65, 16],
      ] as const) {
        const w = new Mesh(sheet, thread);
        w.position.set(p.x + 735, p.y + y - 20, p.z);
        w.rotation.x = tilt;
        w.renderOrder = -4;
        group.add(w);
      }
    }
  }

  // Loose ice, never on top of the road.
  const loose: Matrix4[] = [],
    samples: Vector3[] = [];
  for (let s = 0; s < world.lap; s += 12) samples.push(new Vector3(...frameAt(route, s).p));
  for (let i = 0; i < 900 && loose.length < 260; i++) {
    const s = random() * world.lap,
      f = frameAt(route, s),
      side = random() < 0.5 ? -1 : 1,
      p = new Vector3(...along(f, side * (13 + 60 * random() ** 1.6), -26 + 46 * random())),
      k = 0.5 + 4.2 * random() ** 4;
    if (samples.some((q) => q.distanceTo(p) < 11 + k)) continue;
    const q = new Quaternion().setFromAxisAngle(new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize(), random() * 6.3);
    loose.push(new Matrix4().compose(p, q, new Vector3(k, k * (0.6 + 0.5 * random()), k * (0.7 + 0.5 * random()))));
  }
  if (world.look !== 'night') many(keep(shard(random)), rock, loose, 'loose');

  return {
    group,
    move(dt: number) {
      for (const { o, speed } of spinning) {
        if (speed) o.rotation.z += speed * dt;
        else o.rotation.y += (o.userData.turn as number) * dt;
      }
    },
    closeUp() {
      trash.forEach((x) => x.dispose());
    },
  };
}

/** Stardust around the camera: a box that travels with it, and whatever leaves on one side comes in on the other. */
export function createDust(u: Uniforms, random: () => number): Points {
  const N = 700,
    g = new BufferGeometry();
  g.setAttribute(
    'position',
    new BufferAttribute(
      Float32Array.from({ length: N * 3 }, () => random()),
      3,
    ),
  );
  g.setAttribute(
    'aKind',
    new BufferAttribute(
      Float32Array.from({ length: N }, () => random()),
      1,
    ),
  );
  const p = new Points(
    g,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: { ...u, uPixel: { value: 1 } },
      vertexShader: /* glsl */ `attribute float aKind; uniform float uTime, uPixel; varying vec3 vC; ${COLOR}
      const vec3 BOX = vec3(90.0, 44.0, 90.0);
      void main() {
        vec3 q = position * BOX + vec3(sin(uTime * 0.3 + aKind * 20.0), -uTime * (0.25 + 0.5 * aKind), cos(uTime * 0.23 + aKind * 31.0));
        q = mod(q - cameraPosition + BOX * 0.5, BOX) - BOX * 0.5;
        float d = length(q); vec4 v = viewMatrix * vec4(q + cameraPosition, 1.0); gl_Position = projectionMatrix * v;
        float wink = pow(0.5 + 0.5 * sin(uTime * (1.5 + 3.0 * aKind) + aKind * 90.0), 3.0);
        vC = (rainbow(aKind * 7.0) * 0.75 + 0.30) * (0.25 + 0.75 * wink) * smoothstep(1.8, 6.0, d) * smoothstep(43.0, 24.0, d);
        gl_PointSize = min(uPixel * (0.11 + 0.20 * fract(aKind * 13.0)) * 760.0 / max(-v.z, 1.0), 46.0 * uPixel);
      }`,
      fragmentShader: /* glsl */ `varying vec3 vC;
      void main() {
        vec2 q = abs(gl_PointCoord - 0.5) * 2.0; float r = length(q);
        float a = exp(-r * r * 26.0) * 1.3 + 0.8 * max(exp(-q.x * 20.0) * (1.0 - q.y), exp(-q.y * 20.0) * (1.0 - q.x)) * smoothstep(1.0, 0.1, r);
        gl_FragColor = vec4(vC * a, 1.0);
        #include <colorspace_fragment>
      }`,
    }),
  );
  p.frustumCulled = false;
  p.renderOrder = 4;
  p.name = 'dust';
  return p;
}
