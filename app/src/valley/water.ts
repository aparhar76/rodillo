import { DataTexture, LinearFilter, LinearMipmapLinearFilter, MeshLambertMaterial, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three';
import { inValley, type Commons } from './light';
import { MIRROR, type Reflection } from './reflection';
import { RIBBON, STREAM } from '../world/flow';

/** Slope that a full channel of the wave texture stands for: slopes are stored between -PEAK and PEAK, for waves of slope 1 on average. */
const PEAK = 3.5;

/** A seamless patch of rippled water: slope towards x and z, height, and a second height for the foam.
 *  Slopes and not normals: two layers add up as they are. No wave is shorter than 10 texels, so magnifying it never shows the grid. */
export function createWaves(n = 256): DataTexture {
  let s = 91;
  const rng = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const cos = Float32Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * i) / n)),
    field = (waves: number, from: number, to: number, fall: number) => {
      const h = new Float32Array(n * n);
      for (let w = 0; w < waves; w++) {
        const f = from * (to / from) ** ((w + rng()) / waves),
          a = rng() * 2 * Math.PI,
          kx = Math.round(f * Math.cos(a)),
          kz = Math.round(f * Math.sin(a)),
          phase = Math.floor(rng() * n),
          high = Math.hypot(kx, kz) ** -fall;
        if (!kx && !kz) continue;
        for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) h[z * n + x]! += high * cos[(((kx * x + kz * z + phase) % n) + n) % n]!;
      }
      return normalized(h);
    },
    normalized = (h: Float32Array) => {
      let m = 0,
        q = 0;
      for (const v of h) m += v / h.length;
      for (const v of h) q += (v - m) ** 2 / h.length;
      return h.map((v) => (v - m) / Math.sqrt(q));
    };
  // Real ripples have narrow crests and wide troughs: the exponential sharpens one and flattens the other.
  const h = normalized(field(110, 2, n / 10, 1.12).map((v) => Math.exp(v * 0.45))),
    foam = field(70, 5, n / 10, 0.7),
    at = (x: number, z: number) => h[((z + n) % n) * n + ((x + n) % n)]!,
    dx = h.map((_, i) => at((i % n) + 1, (i / n) | 0) - at((i % n) - 1, (i / n) | 0)),
    dz = h.map((_, i) => at(i % n, ((i / n) | 0) + 1) - at(i % n, ((i / n) | 0) - 1));
  let q = 0;
  for (let i = 0; i < h.length; i++) q += (dx[i]! ** 2 + dz[i]! ** 2) / (2 * h.length);
  const k = 127.5 / PEAK,
    d = new Uint8ClampedArray(n * n * 4);
  for (let i = 0; i < h.length; i++)
    d.set([127.5 + (dx[i]! / Math.sqrt(q)) * k, 127.5 + (dz[i]! / Math.sqrt(q)) * k, 127.5 + h[i]! * k, 127.5 + foam[i]! * k], i * 4);
  const t = new DataTexture(new Uint8Array(d.buffer), n, n, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.generateMipmaps = true;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** Rivers, streams, estuary and sea. `aFlow` (`world/flow.ts`) says where each point runs and how far its shore is.
 *  The bed you see through the water is its color; on top, by Fresnel, what the ripples reflect: sky, hillside and sun. */
export function createWater(c: Commons, reflection: Reflection | null): MeshLambertMaterial {
  return inValley(new MeshLambertMaterial({ color: 0xffffff }), c, {
    keyName: reflection ? 'river-ultra' : 'river',
    uniforms: { tWaves: { value: createWaves() }, ...reflection?.uniforms },
    vertex: ['attribute vec3 aFlow; varying vec3 vFlow;', 'vFlow = aFlow;'],
    fragment: /* glsl */ `
    uniform float uTime; uniform sampler2D tWaves; varying vec3 vFlow;
    vec2 wSlope = vec2(0.0); float wLost = 0.0, wFoam = 0.0, wSea = 0.0, wCrest = 0.0, wBank = 1.0, wShore = 0.0, wMud = 0.0, wBreeze = 1.0;
    ${reflection ? MIRROR : ''}
    /* Two sizes of ripple carried by the current. Each travels for one cycle and starts over while the other hides it. */
    vec4 ripples(vec2 p, vec2 run, float cycle, float amp1, float amp2) {
      float far = floor(cycle), t = cycle - far; vec2 jump = fract(far * vec2(0.381, 0.727)), q = p - run * (t - 0.5);
      vec4 a = texture2D(tWaves, q / 14.3 + jump) * 2.0 - 1.0, b = texture2D(tWaves, vec2(q.x * 0.80 + q.y * 0.60, q.y * 0.80 - q.x * 0.60) / 2.7 + jump.yx) * 2.0 - 1.0;
      return vec4(a.xy * amp1 + vec2(b.x * 0.80 - b.y * 0.60, b.x * 0.60 + b.y * 0.80) * amp2, a.z * 0.6 + b.z * 0.4, a.w * 0.45 + b.w * 0.55) * ${PEAK.toFixed(1)};
    }
    /* What there is in that direction. In a valley, hillside up to a skyline that is high across the river and low along it. */
    vec3 around(vec3 r, vec2 run, float blur) {
      float e = r.y, l = max(length(r.xz), 1e-3); vec2 h = r.xz / l;
      vec3 sky = mix(vec3(0.36, 0.61, 0.90), vec3(0.045, 0.19, 0.56), smoothstep(0.0, 0.55, e)); sky = mix(mix(sky, vec3(0.56, 0.62, 0.68), 0.45), hazeColor(r), exp(-e * 7.0) * 0.8); // clouds included
      float m = length(run), across = mix(0.4, pow(abs(h.x * run.y - h.y * run.x) / max(m, 1e-3), 2.0), smoothstep(0.1, 0.5, m)), az = atan(h.y, h.x),
        line = mix(mix(0.21, 0.37, across) + 0.035 * sin(az * 5.0 + 1.0) + 0.02 * sin(az * 13.0), 0.02, wSea);
      vec3 hill = mix(vec3(0.030, 0.042, 0.016), vec3(0.075, 0.105, 0.060), smoothstep(0.0, 0.30, e)) * (0.85 - 0.5 * dot(h, normalize(V_SOL.xz)));
      hill = mix(hill, hazeColor(r), 0.10 + 0.4 * wSea);
      return mix(hill, sky, smoothstep(line - blur, line + blur, e));
    }`,
    color: /* glsl */ `{
      vec2 p = vWorld.xz; vec4 big = texture2D(uNoise, p / 137.0), stones = texture2D(uNoise, p / 5.9);
      /* Narrow rivers have no gravel to hide their edge: the noise breaks it, wet mud borders it, and past the mud there is nothing. */
      float narrow = step(${(RIBBON / 2).toFixed(1)}, vFlow.z), small = step(${((RIBBON + STREAM) / 2).toFixed(1)}, vFlow.z), size = 1.0 - 0.6 * small,
        edge = vFlow.z - narrow * mix(${RIBBON.toFixed(1)}, ${STREAM.toFixed(1)}, small) + narrow * size * ((big.b - 0.5) * 2.2 + (stones.r - 0.5) * 2.0 + (stones.b - 0.5) * 0.9);
      wShore = mix(edge, max(edge, 0.0) * mix(1.4, 4.0, small), narrow); wMud = narrow * (1.0 - smoothstep(-0.12, 0.10, edge));
      wSea = 1.0 - smoothstep(0.4, 1.2, vWorld.y); // water within a meter of elevation is the sea or an estuary
      float speed = length(vFlow.xy), riffle = smoothstep(0.75, 1.6, speed + (big.g - 0.5) * 1.3) * (1.0 - wSea);
      vec2 run = vFlow.xy + vec2(0.13, 0.07) * (1.0 + 2.0 * wSea); // plus a little breeze, the same everywhere
      float amp1 = mix(mix(0.030, 0.085, riffle), 0.050, wSea) * (0.55 + 0.9 * big.b), amp2 = mix(mix(0.035, 0.105, riffle), 0.050, wSea) * (0.45 + 1.1 * big.r);
      /* Each place restarts at its own moment, or the whole river would beat at once. */
      const float CYCLE = 5.0; float beat = uTime / CYCLE + big.r * 0.7, k = abs(2.0 * fract(beat) - 1.0);
      vec4 w = ripples(p, run * CYCLE, beat, amp1, amp2) * (1.0 - k) + ripples(p + 7.7, run * CYCLE, beat + 0.5, amp1, amp2) * k;
      w /= sqrt(k * k + (1.0 - k) * (1.0 - k)); // halfway between the two the waves would be lower
      wSlope = w.xy;
      /* What the mipmaps smooth out in the distance is still there: it widens the reflections instead. */
      wLost = (amp1 * amp1 * smoothstep(0.1, 3.0, length(fwidth(p))) + amp2 * amp2 * smoothstep(0.02, 0.8, length(fwidth(p)))) * 1.6;
      float deep = 0.05 + 0.95 * smoothstep(-0.5, 9.0, wShore + (big.g - 0.5) * 7.0 * smoothstep(0.0, 4.0, wShore)) * (1.0 - 0.45 * riffle);
      vec3 bed = mix(vec3(0.050, 0.044, 0.028), vec3(0.150, 0.132, 0.095), stones.b * 0.30 + stones.a * 0.70) * (0.75 + 0.5 * big.b);
      vec3 through = exp(-deep * vec3(2.7, 2.3, 3.5));
      vec3 river = bed * through + vec3(0.025, 0.036, 0.020) * (1.0 - through), sea = mix(vec3(0.028, 0.072, 0.075), vec3(0.052, 0.112, 0.108), big.r * 0.6 + big.g * 0.4);
      diffuseColor.rgb = mix(river, mix(bed * vec3(0.55, 0.75, 0.65), sea, smoothstep(-1.0, 9.0, wShore + (big.b - 0.5) * 4.0)), wSea);
      wCrest = w.z * 0.6 + w.w * 0.8; wBank = smoothstep(-0.2, 1.7, wShore); wBreeze = 0.72 + 0.56 * smoothstep(0.3, 0.7, big.r * 0.6 + big.g * 0.4);
      diffuseColor.rgb *= 0.62 + 0.38 * wBank; // wet and in the shade of the bank
      /* White water only on the crests of the riffles, torn by the bubbles. */
      wFoam = riffle * smoothstep(0.6, 3.4, w.z + w.w * 0.8 + riffle * 0.5) * smoothstep(0.40, 0.80, big.g) * 0.6;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.66, 0.66), wFoam);
      float dry = smoothstep(0.0, 1.3, -edge / size); vec3 mud = mix(vec3(0.034, 0.027, 0.016), vec3(0.125, 0.108, 0.076), stones.a * 0.75 + stones.b * 0.25) * (0.60 + 0.55 * dry);
      diffuseColor.rgb = mix(diffuseColor.rgb, mix(mud, vec3(0.052, 0.058, 0.018), dry * 0.5), wMud); wSlope *= 1.0 - wMud;
      if (narrow > 0.5 && -edge > size * (0.65 + (stones.a - 0.5) * 1.5 + (stones.g - 0.5) * 0.8)) discard;
    }`,
    normal: 'vec3 wUp = inverseTransformDirection(normal, viewMatrix), wN = normalize(wUp / max(wUp.y, 0.3) + vec3(-wSlope.x, 0.0, -wSlope.y)); normal = normalize((viewMatrix * vec4(wN, 0.0)).xyz);',
    final: /* glsl */ `{
      vec3 V = normalize(cameraPosition - vWorld), r = reflect(-V, wN); r.y = abs(r.y); float nv = max(dot(V, wN), 0.0), rough = sqrt(wLost);
      float mirrored = (0.02 + 0.98 * pow(1.0 - nv, 5.0) / (1.0 + 5.0 * rough)) * (1.0 - wFoam) * (0.55 + 0.45 * wBank) * (1.0 - wMud);
      vec3 seen = around(r, vFlow.xy, 0.05 + rough) * wBreeze;
      ${reflection ? 'seen = mix(seen, mirror(normalize(r + vec3(0.0, 0.02, 0.0)), 1.0 + 8.0 * rough), uMirror);' : ''}
      /* The sun glints where a ripple has just the slope that sends it to the eye. Far away the lost ripples would average it
         into a sheet of sand: there it stays in streaks, on the crests that can still be told apart. */
      vec3 H = normalize(V + V_SOL); vec2 off = H.xz / H.y - wN.xz / wN.y; float wide = 0.0009 + wLost * 0.6, far = smoothstep(0.0, 0.0022, wLost);
      float glint = exp(-dot(off, off) / (2.0 * wide)) / (6.2832 * wide) * (0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0)) / (4.0 * max(nv, 0.15) * H.y * H.y * H.y * H.y);
      float lit = dot(reflectedLight.directDiffuse, vec3(1.0)) * 3.1416 / max(dot(diffuseColor.rgb * vLeafLight, vec3(1.0)) * max(dot(wN, V_SOL), 0.05), 1e-4); // shadows of trees and bridges
      vec3 sun = vLeafLight * glint * clamp(lit, 0.0, 1.0); sun /= 1.0 + dot(sun, vec3(0.3, 0.6, 0.1)) / 0.75; sun *= mix(0.42 + 0.58 * smoothstep(-0.4, 1.4, wCrest), 0.07 + 0.75 * smoothstep(0.15, 1.5, wCrest), far);
      gl_FragColor.rgb = gl_FragColor.rgb * (1.0 - mirrored) + seen * mirrored + sun * (1.0 - wFoam) * (1.0 - wMud);
    }`,
  });
}
