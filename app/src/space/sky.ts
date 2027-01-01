import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CubeCamera,
  DoubleSide,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  WebGLCubeRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { COLOR, DOWN } from './glsl';

/** Everything far away in a single pass: nebula, galaxy, sun and the planet, which is a sphere solved in the shader. */
export function createSpaceSky(noise: { value: Texture }, time: { value: number }, night = false) {
  const bake = { value: 0 };
  const m = new Mesh(
    new SphereGeometry(5000, 32, 20),
    new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      defines: night ? { NIGHT: '' } : {},
      uniforms: { uNoise: noise, uTime: time, uBake: bake },
      vertexShader:
        'varying vec3 vD; void main() { vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }',
      fragmentShader: /* glsl */ `varying vec3 vD; uniform sampler2D uNoise; uniform float uTime, uBake; ${COLOR}
      const vec3 P = vec3(${DOWN.toArray().map((x) => x.toFixed(4))});
      const float R = 0.905;
      vec4 cloudsAt(vec3 q, float k) { return texture2D(uNoise, q.xy * k + q.z * k * vec2(0.71, -0.53)); }
      vec3 nebula(vec3 d) {
        vec4 w = cloudsAt(d, 0.11);
        vec3 q = d + (w.rgb - 0.5) * 0.55;
        float a = cloudsAt(q, 0.17).g, b = cloudsAt(q.yzx, 0.29).g, c = cloudsAt(q.zxy + 0.3, 0.63).b;
        float across = dot(d, normalize(vec3(0.35, 0.80, 0.48))) - 0.10 + (w.g - 0.5) * 0.30, band = exp(-across * across * 9.0);
        float mass = smoothstep(0.36, 0.86, a * 0.62 + b * 0.30 + c * 0.16) * (0.35 + 0.95 * band);
        float lanes = smoothstep(0.52, 0.70, c * 0.55 + b * 0.55);
        vec3 col = mix(vec3(0.006, 0.006, 0.030), vec3(0.022, 0.012, 0.075), smoothstep(-0.2, 0.7, d.y));
        vec3 tint = mix(vec3(0.17, 0.05, 0.50), vec3(0.62, 0.10, 0.52), smoothstep(0.42, 0.68, b));
        tint = mix(tint, vec3(0.04, 0.30, 0.62), smoothstep(0.50, 0.74, w.b) * 0.75);
        col += tint * mass * (1.0 - 0.72 * lanes) * 0.62;
        col += vec3(1.0, 0.72, 0.86) * pow(mass, 3.0) * band * 0.38;
        return col;
      }
      vec3 galaxy(vec3 d) {
        const vec3 G = vec3(-0.8234, 0.4117, 0.3907);
        float k = dot(d, G); if (k < 0.90) return vec3(0.0);
        vec3 x = normalize(vec3(0.5, 0.9, 0.105) - G * dot(vec3(0.5, 0.9, 0.105), G)), y = cross(G, x);
        vec2 p = vec2(dot(d, x), dot(d, y) * 2.3) / 0.34; float r = length(p), t = atan(p.y, p.x);
        float arms = 0.5 + 0.5 * cos(2.0 * t + 7.0 * log(r + 0.08) + uTime * 0.01);
        float grain = texture2D(uNoise, p * 0.55).b;
        return (mix(vec3(0.45, 0.35, 1.0), vec3(1.0, 0.78, 0.62), exp(-r * 4.0)) * (exp(-r * 3.4) * (0.20 + 1.5 * arms * grain) + exp(-r * r * 60.0) * 1.6)) * smoothstep(1.0, 0.55, r);
      }
      vec3 planet(vec3 n, float facing) {
        vec3 A = normalize(cross(P, vec3(0.0, 0.0, 1.0))), B = cross(P, A);
        vec2 u = vec2(dot(n, A), dot(n, B)) + uTime * vec2(0.00035, 0.0001);
        vec4 w = texture2D(uNoise, u * 1.3);
        float land = smoothstep(0.50, 0.56, texture2D(uNoise, u * 0.9 + 0.21).g * 0.72 + texture2D(uNoise, u * 4.0).g * 0.28);
        vec2 q = u + (w.rg - 0.5) * 0.10;
        float cloud = texture2D(uNoise, q * vec2(1.7, 2.9)).g * 0.55 + texture2D(uNoise, q * 7.0 + 0.4).g * 0.30 + texture2D(uNoise, q * 21.0).g * 0.18;
        cloud = smoothstep(0.53, 0.72, cloud);
        float sun = dot(n, STAR), day = smoothstep(-0.10, 0.42, sun + 0.16);
        vec3 ground = mix(vec3(0.004, 0.090, 0.420), mix(vec3(0.03, 0.30, 0.16), vec3(0.42, 0.34, 0.14), smoothstep(0.35, 0.65, w.b)), land * 0.9);
        vec3 c = mix(ground, vec3(0.78, 0.86, 1.0), cloud * 0.88) * (0.05 + 1.0 * day);
        c += vec3(1.0, 0.62, 0.30) * (1.0 - day) * land * (1.0 - cloud) * pow(texture2D(uNoise, u * 15.0).a, 7.0) * 1.1;
        float air = pow(clamp(1.0 - facing, 0.0, 1.0), 2.6);
        return mix(c, vec3(0.05, 0.36, 1.0) * (0.16 + 1.15 * day), air * 0.80);
      }
      void main() {
        vec3 d = normalize(vD); float k = dot(d, P), off = sqrt(max(0.0, 1.0 - k * k)), s = max(dot(d, STAR), 0.0);
        vec3 col;
        #ifdef NIGHT
        // Almost black, with a breath of color; the glass still gets a sun and a glow to reflect.
        col = nebula(d) * 0.16 + galaxy(d) * 0.7 + vec3(0.014, 0.010, 0.045) * pow(clamp(1.0 - abs(d.y), 0.0, 1.0), 4.0);
        #else
        if (k > 0.0 && off < R) {
          float e = sqrt(R * R - off * off);
          col = planet((d * (k - e) - P) / R, e / R);
        } else {
          col = nebula(d) + galaxy(d);
        }
        float day = smoothstep(-0.55, 0.75, dot(normalize(d - P * k), STAR)), out1 = acos(clamp(k, -1.0, 1.0)) - asin(R);
        col += vec3(0.14, 0.42, 1.0) * (0.12 + 1.15 * day) * (exp(-max(out1, 0.0) * 55.0) * 0.95 + exp(-max(out1, 0.0) * 11.0) * 0.16) * step(0.0, out1);
        #endif
        col += vec3(1.0, 0.84, 0.66) * (pow(s, 5200.0) * 16.0 + pow(s, 420.0) * 0.8 + pow(s, 30.0) * 0.14);
        gl_FragColor = vec4(uBake > 0.5 ? col : finish(col), 1.0);
        #include <colorspace_fragment>
      }`,
    }),
  );
  m.frustumCulled = false;
  m.renderOrder = 10;
  m.name = 'sky';
  return {
    mesh: m,
    /** The same sky, small, for whatever shines. It is painted once. */
    environment(renderer: WebGLRenderer): WebGLCubeRenderTarget {
      const t = new WebGLCubeRenderTarget(256, {
          type: HalfFloatType,
          generateMipmaps: true,
          minFilter: LinearMipmapLinearFilter,
          magFilter: LinearFilter,
        }),
        scene = new Scene(),
        parent = m.parent;
      bake.value = 1;
      scene.add(m);
      new CubeCamera(1, 10_000, t).update(renderer, scene);
      bake.value = 0;
      if (parent) parent.add(m);
      else scene.remove(m);
      return t;
    },
  };
}

/** A shooting star now and then, always ahead of whoever looks. While there is none, nothing is drawn. */
export function createMeteor(random: () => number = Math.random) {
  const LASTS = 1.1,
    from = new Vector3(),
    to = new Vector3(),
    done = { value: 0 },
    g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 0, 1, 0, 1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  const mesh = new Mesh(
    g,
    new ShaderMaterial({
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: { uFrom: { value: from }, uTo: { value: to }, uDone: done },
      vertexShader: /* glsl */ `uniform vec3 uFrom, uTo; uniform float uDone; varying vec2 vS;
      void main() {
        /* It slows down as it burns out, and the tail catches up with the head. */
        float head = 1.0 - (1.0 - uDone) * (1.0 - uDone), tail = max(0.0, head - 0.42 * (1.0 - uDone * 0.7));
        vS = position.xy; vec3 d = normalize(mix(uFrom, uTo, mix(tail, head, position.x)));
        d += normalize(cross(d, uTo - uFrom)) * position.y * 0.0055;
        vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * d * 100.0, 1.0); gl_Position = p.xyww;
      }`,
      fragmentShader: /* glsl */ `varying vec2 vS; uniform float uDone;
      void main() {
        float w = abs(vS.y), a = vS.x * vS.x * smoothstep(1.0, 0.95, vS.x) * exp(-w * w * mix(40.0, 14.0, vS.x)) * (1.0 - w), core = smoothstep(0.93, 0.985, vS.x) * (1.0 - smoothstep(0.985, 1.0, vS.x));
        gl_FragColor = vec4((mix(vec3(0.35, 0.45, 1.0), vec3(1.0, 0.93, 0.80), vS.x) * a * 1.1 + core * exp(-w * w * 10.0)) * smoothstep(0.0, 0.12, uDone) * smoothstep(1.0, 0.6, uDone), 1.0);
        #include <colorspace_fragment>
      }`,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = -5;
  mesh.name = 'meteor';
  mesh.visible = false;
  let wait = 3 + 4 * random();
  return {
    mesh,
    /** `heading`: where the rider looks, as in `pointAt`. */
    move(dt: number, heading: number): void {
      if (mesh.visible) {
        done.value += dt / LASTS;
        if (done.value >= 1) mesh.visible = false;
        return;
      }
      if ((wait -= dt) > 0) return;
      wait = 7 + 9 * random();
      const way = random() < 0.5 ? -1 : 1,
        point = (side: number, up: number, v: Vector3) =>
          v.set(Math.sin(side + heading) * Math.cos(up), Math.sin(up), -Math.cos(side + heading) * Math.cos(up));
      const side = -way * (0.1 + 0.3 * random()),
        up = 0.2 + 0.14 * random();
      point(side, up, from);
      point(side + way * (0.3 + 0.2 * random()), up - 0.08 - 0.08 * random(), to);
      done.value = 0;
      mesh.visible = true;
    },
    closeUp(): void {
      g.dispose();
      mesh.material.dispose();
    },
  };
}

/** Fixed stars. A few are large and have rays. */
export function createStars(time: { value: number }, random: () => number, night = false): Points {
  const N = night ? 3800 : 2600,
    pos = new Float32Array(N * 3),
    data = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const y = night ? random() * 2 - 1 : random() * 1.35 - 0.35,
      a = random() * Math.PI * 2,
      h = Math.sqrt(Math.max(0, 1 - y * y));
    pos.set([h * Math.cos(a), y, h * Math.sin(a)], i * 3);
    data.set([random() < 0.022 ? 9 + 11 * random() : 1.2 + 2.2 * random() ** 4, random(), random()], i * 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('aStar', new BufferAttribute(data, 3));
  const p = new Points(
    g,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      defines: night ? { NIGHT: '' } : {},
      uniforms: { uTime: time, uPixel: { value: 1 } },
      vertexShader: /* glsl */ `attribute vec3 aStar; uniform float uTime, uPixel; varying vec4 vC; varying float vBig;
      const vec3 P = vec3(${DOWN.toArray().map((x) => x.toFixed(4))});
      void main() {
        vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position * 100.0, 1.0); gl_Position = p.xyww;
        float k = dot(position, P), hidden = k > 0.0 ? smoothstep(0.905, 0.935, sqrt(1.0 - k * k)) : 1.0;
        #ifdef NIGHT
        hidden = 1.0;
        #endif
        float wink = 0.72 + 0.28 * sin(uTime * (0.6 + 2.4 * aStar.y) + aStar.z * 40.0);
        vBig = step(6.0, aStar.x);
        vC = vec4(mix(vec3(0.66, 0.78, 1.0), vec3(1.0, 0.86, 0.72), aStar.z) * wink * hidden * (vBig > 0.5 ? 1.0 : 0.35 + 0.65 * aStar.y), 1.0);
        gl_PointSize = aStar.x * uPixel * (vBig > 0.5 ? 0.8 + 0.2 * wink : 1.0);
      }`,
      fragmentShader: /* glsl */ `varying vec4 vC; varying float vBig;
      void main() {
        vec2 q = abs(gl_PointCoord - 0.5) * 2.0; float r = length(q);
        float a = vBig > 0.5 ? exp(-r * r * 22.0) + 0.75 * max(exp(-q.x * 26.0) * (1.0 - q.y), exp(-q.y * 26.0) * (1.0 - q.x)) * smoothstep(1.0, 0.2, r) : smoothstep(1.0, 0.1, r);
        gl_FragColor = vec4(vC.rgb * a, 1.0);
        #include <colorspace_fragment>
      }`,
    }),
  );
  p.frustumCulled = false;
  p.renderOrder = -5;
  p.name = 'stars';
  return p;
}
