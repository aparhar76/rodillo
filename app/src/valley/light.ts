import {
  BackSide,
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  Mesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  RGBAFormat,
  ShaderChunk as CHUNK,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  UnsignedByteType,
  Vector2,
  Vector3,
  type Texture,
  type WebGLProgramParametersWithUniforms,
} from 'three';

/** Mid-morning in autumn, just after the rain: sun at 25° from the southeast, almost along the valley axis, and clean air. */
const azimuth = (163 * Math.PI) / 180,
  high = (25 * Math.PI) / 180;
export const SUN = new Vector3(Math.sin(azimuth) * Math.cos(high), Math.sin(high), -Math.cos(azimuth) * Math.cos(high));
export type Look = { sun: Color; sunStrength: number; exposure: number; saturation: number; contrast: number };
export const LUZ = {
  sun: new Color(1.0, 0.93, 0.8),
  sunStrength: 6,
  sky: new Color(0.5, 0.68, 0.95),
  ground: new Color(0.2, 0.25, 0.16),
  skyStrength: 1.9,
  exposure: 1.16,
  saturation: 1.24,
  contrast: 0.72,
};
/** The space circuits have their own sky and keep a warmer, softer light. */
export const SPACE_LIGHT: Look = { sun: new Color(1.0, 0.86, 0.66), sunStrength: 5.2, exposure: 1.2, saturation: 1.16, contrast: 0.55 };

const v3 = (v: Vector3 | Color) => {
  const a = v.toArray();
  return `vec3(${a.map((x) => x.toFixed(4)).join(',')})`;
};
/** Height-based haze: denser at the valley floor, golden only around the sun and blue everywhere else, so the ridges stay crisp. */
const HAZE = /* glsl */ `
const vec3 V_SOL = ${v3(SUN)};
vec3 hazeColor(vec3 d) {
  float s = max(dot(d, V_SOL), 0.0);
  return mix(vec3(0.40, 0.57, 0.76), vec3(0.86, 0.84, 0.76), 0.04 + 0.286 * pow(s, 6.0)) + vec3(1.0, 0.74, 0.42) * (0.11 * pow(s, 10.0) + 0.1925 * pow(s, 60.0));
}
float hazeAmount(vec3 w, float eye, float background) {
  float d = length(w), H = 65.0, k = clamp(w.y / H, -5.0, 9.0), b = exp(-clamp((eye - background) / H, 0.0, 9.0));
  float m = abs(k) > 1e-3 ? (1.0 - exp(-k)) / k : 1.0;
  return 1.0 - exp(-max(d - 25.0, 0.0) * (b * m / 5200.0 + 1.0 / 30000.0));
}`;

/** `uBackground`: elevation of the valley floor where the bike is, so the haze rises with it. */
export type Commons = {
  uBackground: { value: number };
  uNoise: { value: Texture };
  uShade: { value: Texture };
  uSide: { value: Vector2 };
  uTime: { value: number };
};
export type Chunks = {
  vertex?: [string, string];
  fragment?: string;
  color?: string;
  normal?: string;
  roughnessVal?: string;
  final?: string;
  /** Tweaks `irradiance`, the light arriving from everywhere. */ ambience?: string;
  uniforms?: Record<string, { value: unknown }>;
  keyName: string;
};

/** A replacement that doesn't find its text leaves the shader unpatched with no warning: here it stops. */
export function graft(source: string, changeSet: readonly (readonly [string, string])[]): string {
  for (const [old, isNew] of changeSet) {
    if (!source.includes(old)) throw new Error(`Shader without "${old}": three.js has changed`);
    source = source.replace(old, () => isNew);
  }
  return source;
}

/** Gives a material the haze, the relief shadow and its own snippets. `vWorld` is available to all. */
export function inValley<M extends MeshLambertMaterial | MeshStandardMaterial>(m: M, c: Commons, t: Chunks): M {
  m.fog = false;
  m.customProgramCacheKey = () => `valley-${t.keyName}`;
  m.onBeforeCompile = (s: WebGLProgramParametersWithUniforms) => {
    Object.assign(s.uniforms, c, t.uniforms);
    const [vPars, vBody] = t.vertex ?? ['', ''];
    s.vertexShader = graft(s.vertexShader, [
      ['#include <common>', `#include <common>\nvarying vec3 vWorld; uniform float uTime;\n${vPars}`],
      ['#include <begin_vertex>', `#include <begin_vertex>\n${vBody}`],
      [
        '#include <project_vertex>',
        `#include <project_vertex>
        { vec4 q = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          q = instanceMatrix * q;
        #endif
        vWorld = (modelMatrix * q).xyz; }`,
      ],
    ]);
    const direct = 'getDirectionalLightInfo( directionalLight, directLight );';
    s.fragmentShader = graft(s.fragmentShader, [
      [
        '#include <common>',
        `#include <common>\nvarying vec3 vWorld; uniform sampler2D uNoise, uShade; uniform vec2 uSide; uniform float uBackground; float vRough = 1.0; vec3 vLeafLight = vec3(0.0);\n${HAZE}\n${t.fragment ?? ''}`,
      ],
      ['#include <map_fragment>', `#include <map_fragment>\n${t.color ?? ''}`],
      ['#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${t.normal ?? ''}`],
      ...(t.roughnessVal ? [['#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${t.roughnessVal}`] as const] : []),
      [
        '#include <opaque_fragment>',
        `#include <opaque_fragment>\n${t.final ?? ''}\n{ vec3 w = vWorld - cameraPosition; gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(normalize(w)), hazeAmount(w, cameraPosition.y, uBackground)); }`,
      ],
      [
        '#include <lights_fragment_begin>',
        graft(CHUNK.lights_fragment_begin, [
          [direct, `${direct}\ndirectLight.color *= texture2D(uShade, vWorld.xz / uSide).r;\nvLeafLight = directLight.color;`],
        ]) + (t.ambience ? `\n${t.ambience}\n` : ''),
      ],
    ]);
  };
  return m;
}

/** Seamlessly repeating noise: four channels at different scales. */
export function createNoise(): DataTexture {
  const n = 256,
    d = new Uint8Array(n * n * 4);
  let s = 386;
  const rng = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  [
    [4, 5],
    [8, 5],
    [16, 4],
    [64, 2],
  ].forEach(([base, octaves], channel) => {
    const a = new Float32Array(n * n);
    let weight = 1;
    for (let o = 0; o < octaves!; o++, weight *= 0.5) {
      const r = base! << o,
        g = Float32Array.from({ length: r * r }, rng);
      for (let f = 0; f < n; f++)
        for (let c = 0; c < n; c++) {
          const y = (f / n) * r,
            x = (c / n) * r,
            y0 = y | 0,
            x0 = x | 0,
            u = (x - x0) ** 2 * (3 - 2 * (x - x0)),
            v = (y - y0) ** 2 * (3 - 2 * (y - y0)),
            G = (i: number, j: number) => g[(i % r) * r + (j % r)]!;
          a[f * n + c]! +=
            weight * ((G(y0, x0) * (1 - u) + G(y0, x0 + 1) * u) * (1 - v) + (G(y0 + 1, x0) * (1 - u) + G(y0 + 1, x0 + 1) * u) * v);
        }
    }
    let lo = Infinity,
      hi = -Infinity;
    a.forEach((v) => {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    });
    a.forEach((v, i) => {
      d[i * 4 + channel] = (255 * (v - lo)) / (hi - lo);
    });
  });
  const t = new DataTexture(d, n, n, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.generateMipmaps = true;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

export async function loadTextureFile(name: string, color = true): Promise<Texture> {
  const t = await new TextureLoader().loadAsync(`./tex/${name}.webp`);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = color ? SRGBColorSpace : LinearSRGBColorSpace;
  return t;
}

const TONES = CHUNK.tonemapping_pars_fragment;
/** AgX copes well with the sun head-on, but comes out washed out: contrast and color are given back to it. Call it before any shader is compiled. */
export function setTones(look: Look): void {
  CHUNK.tonemapping_pars_fragment = graft(TONES, [
    [
      'vec3 CustomToneMapping( vec3 color ) { return color; }',
      `vec3 CustomToneMapping( vec3 color ) {
  vec3 a = AgXToneMapping( color ); float l = dot( a, vec3( 0.2126, 0.7152, 0.0722 ) );
  a = max( mix( vec3( l ), a, ${look.saturation.toFixed(3)} ), 0.0 );
  vec3 g = pow( a, vec3( 0.4545 ) ); g = mix( g, g * g * ( 3.0 - 2.0 * g ), ${look.contrast.toFixed(3)} ); return pow( g, vec3( 2.2 ) ); }`,
    ],
  ]);
}

export function createSky(c: Commons): Mesh {
  const m = new Mesh(
    new SphereGeometry(5000, 32, 20),
    new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      uniforms: { uNoise: c.uNoise, uTime: c.uTime },
      vertexShader:
        'varying vec3 vD; void main() { vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }',
      fragmentShader: `varying vec3 vD; uniform sampler2D uNoise; uniform float uTime; ${HAZE}
      /* Heaps of cloud: large masses with bites taken out of them, not a veil. */
      float heap(vec2 q) {
        vec2 w = texture2D(uNoise, q * 0.09).rg - 0.5;
        float mass = texture2D(uNoise, q * 0.075 + w * 0.05 + uTime * 0.0006).g, puffs = 1.0 - abs(texture2D(uNoise, q * 0.21 + w * 0.10).b * 2.0 - 1.0);
        return mass * 0.70 + puffs * 0.13 + texture2D(uNoise, q * 0.62).b * 0.17;
      }
      void main() {
        vec3 d = normalize(vD); float s = max(dot(d, V_SOL), 0.0), y = max(d.y, 0.0);
        vec3 col = mix(vec3(0.36, 0.61, 0.90), vec3(0.045, 0.19, 0.56), smoothstep(0.0, 0.55, y));
        vec2 q = d.xz / (y + 0.22);
        /* The cloud a little closer to the sun tells which side is lit; overhead you see its gray belly. */
        float n = heap(q), sunward = heap(q + normalize(V_SOL.xz) * 0.16), cloud = smoothstep(0.59, 0.70, n), thick = smoothstep(0.60, 0.80, n);
        float lit = clamp(0.62 + (n - sunward) * 5.0 - thick * 0.35, 0.0, 1.0);
        vec3 cn = mix(vec3(0.50, 0.58, 0.70), vec3(1.10, 1.10, 1.08), lit) + vec3(1.0, 0.80, 0.55) * pow(s, 6.0) * (1.0 - thick * 0.8) * 0.6;
        col = mix(col, cn, cloud * 0.94 * smoothstep(0.03, 0.16, y));
        col += vec3(1.0, 0.80, 0.52) * (pow(s, 8.0) * 0.16 + pow(s, 90.0) * 0.6 + pow(s, 1400.0) * 1.6) + vec3(1.0, 0.92, 0.78) * smoothstep(0.9994, 0.9998, s) * 9.0 * (1.0 - thick);
        col = mix(col, hazeColor(d), exp(-y * 16.0) * 0.88);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    }),
  );
  m.frustumCulled = false;
  m.renderOrder = 10;
  m.name = 'sky';
  return m;
}
