import { DoubleSide, MeshLambertMaterial, MeshStandardMaterial, type Texture } from 'three';
import { createNumbers } from './numbers';
import { loadTextureFile, inValley, type Commons } from './light';
import { ROCK, ROCK_NORMAL, ROCK_VERTEX } from './rock';
import { FUNCTIONS, VERTEX } from './facade';
import { MIRROR, facadeUltra, type Reflection } from './reflection';
import type { Window } from '../world/window';
import { CROWN_GEAR, ROOF_SLOPE } from '../world/build';

export type Textures = Record<
  'asphalt' | 'asphalt_n' | 'wall' | 'wall_n' | 'moss' | 'rock' | 'meadow' | 'woodland' | 'roofTile' | 'plaster' | 'leaves' | 'backgrounds',
  Texture
>;
export async function loadTextures(): Promise<Textures> {
  const names = [
    'asphalt',
    'asphalt_n',
    'wall',
    'wall_n',
    'moss',
    'rock',
    'meadow',
    'woodland',
    'roofTile',
    'plaster',
    'leaves',
    'backgrounds',
  ] as const;
  const t = await Promise.all(names.map((n) => loadTextureFile(n, !n.endsWith('_n') && n !== 'rock')));
  return Object.fromEntries(names.map((n, i) => [n, t[i]])) as Textures;
}

export function createMaterials(v: Window, c: Commons, t: Textures, /** Ultra only. */ reflection: Reflection | null = null) {
  const u = (x: Record<string, Texture>) => Object.fromEntries(Object.entries(x).map(([k, value]) => [k, { value }]));
  const ground = inValley(new MeshLambertMaterial({ color: 0xffffff }), c, {
    keyName: 'ground',
    uniforms: u({ tMeadow: t.meadow, tWoodland: t.woodland, tMoss: t.moss, tRock: t.rock, tAerial: v.aerial, tMap: v.mapView }),
    fragment: `uniform sampler2D tMeadow, tWoodland, tMoss, tAerial, tMap;\n${ROCK}`,
    normal: ROCK_NORMAL,
        vertex: ROCK_VERTEX,
    color: `{
      vec2 x = vWorld.xz; float d = distance(vWorld, cameraPosition);
      vec4 a = texture2D(uNoise, x / 210.0), b = texture2D(uNoise, x / 27.0), e = texture2D(uNoise, x / 5.3);
      vec4 mapView = texture2D(tMap, x / uSide);
      mat2 g = mat2(0.80, 0.60, -0.60, 0.80);
      vec3 grass = mix(texture2D(tMeadow, x / 2.3).rgb, texture2D(tMeadow, g * x / 5.7).rgb, 0.45);
      grass *= mix(vec3(0.27, 0.50, 0.18), vec3(0.42, 0.56, 0.24), smoothstep(0.3, 0.75, a.g * 0.6 + b.r * 0.5));
      float steep = steepness(), side = smoothstep(0.22, 0.36, steep); vec3 dx = dFdx(vWorld), dy = dFdy(vWorld);
      vec3 sheet = mix(texture2D(tWoodland, x / 2.6).rgb, texture2D(tWoodland, g * x / 6.9).rgb, 0.4);
      if (side > 0.0) { grass = mix(grass, sideways(tMeadow, 3.1, dx, dy) * vec3(0.33, 0.52, 0.20), side); sheet = mix(sheet, sideways(tWoodland, 3.4, dx, dy), side); }
      sheet *= vec3(0.62, 0.52, 0.42);
      vec3 bush = grass * mix(vec3(0.95, 0.80, 0.62), vec3(0.62, 0.74, 0.62), b.g);
      float mo = smoothstep(0.35, 0.65, mapView.r + (b.g - 0.5) * 0.6), pr = smoothstep(0.35, 0.65, mapView.g + (b.r - 0.5) * 0.5);
      vec3 col = mix(mix(bush, grass, pr), mix(sheet, grass * 0.55, smoothstep(0.55, 0.75, e.g)), mo);
      float dropout = 1.0 - normalize(cross(dFdx(vWorld), dFdy(vWorld))).y;
      dropout = min(dropout, 2.0 - dropout);
      vec3 earth = texture2D(tMoss, vec2(x.x + x.y, vWorld.y) / 3.1).rgb * vec3(0.72, 0.66, 0.60);
      col = mix(col, earth, smoothstep(0.34, 0.55, dropout + (b.b - 0.5) * 0.3) * 0.55);
      col = mix(col, bush * vec3(0.55, 0.70, 0.46) * (0.7 + 0.6 * e.r), smoothstep(0.09, 0.24, dropout + (b.r - 0.5) * 0.12) * 0.72 * (1.0 - mo)); // a steep hillside isn't a mown meadow
      float pavement = smoothstep(0.46, 0.54, mapView.a + (e.g - 0.5) * 0.10 + (b.b - 0.5) * 0.12) * (1.0 - smoothstep(0.03, 0.07, dropout)); // on an embankment there's no paving base
      vec4 grain = texture2D(uNoise, x / 0.9); float leaves = smoothstep(0.62, 0.80, e.b * 0.5 + b.g * 0.55);
      vec3 paving = vec3(0.235, 0.225, 0.205) * (0.70 + 0.28 * grain.a + 0.22 * e.r + 0.20 * b.g);
      vec2 slab = abs(fract(x / 3.2) - 0.5) * 3.2; paving *= 1.0 - 0.35 * smoothstep(1.575, 1.59, max(slab.x, slab.y)) * (1.0 - smoothstep(12.0, 30.0, d));
      col = mix(col, mix(paving, earth, leaves * 0.35), pavement);
      vec3 photo = texture2D(tAerial, x / uSide, 4.0 * smoothstep(0.15, 0.4, steep)).rgb, aerial;
      aerial = livelyPhoto(photo);
      col = mix(col, aerial * (0.8 + 0.4 * b.g), smoothstep(50.0, 330.0, d) * 0.86);
      // From the air the photo, at 2 m per pixel, comes out smooth: a meadow has tufts, rushes and bare patches every few meters.
      float t3 = texture2D(uNoise, g * x / 13.0).b, t1 = texture2D(uNoise, x / 3.7).g, farAway = smoothstep(22.0, 75.0, d) * (1.0 - pavement);
      float bushes = smoothstep(0.50, 0.66, t1 * 0.55 + t3 * 0.50), lightTones = smoothstep(0.55, 0.75, e.g * 0.5 + t3 * 0.55);
      col *= mix(1.0, (0.80 + 0.40 * e.r) * mix(1.0, 0.66, bushes * (1.0 - mo)), farAway); col = mix(col, col * vec3(1.28, 1.16, 0.92), lightTones * farAway * (1.0 - mo) * 0.55);
      diffuseColor.rgb = col * mix(0.80 + 0.34 * b.r, 1.0, pavement) * mix(1.0, 0.72, mo * (1.0 - smoothstep(200.0, 500.0, d)));
      float rock = rockiness(photo, steep, b.b) * (1.0 - pavement) * (1.0 - 0.7 * mo);
      if (rock > 0.01) { // among houses a gray slope is an embankment, not a cliff
        vec2 o = vec2(28.0, 0.0); float town = max(max(texture2D(tMap, (x + o) / uSide).a, texture2D(tMap, (x - o) / uSide).a), max(texture2D(tMap, (x + o.yx) / uSide).a, texture2D(tMap, (x - o.yx) / uSide).a));
        rock *= 1.0 - smoothstep(0.2, 0.6, town);
      }
      diffuseColor.rgb = withRock(diffuseColor.rgb, photo, rock, d, dx, dy);
    }`,
  });

  /** Streets and paths have the same asphalt with no painted lines. */
  const asphalt = (
    keyName: string,
    painted: boolean,
    /** Junction surface: no centerline, no edges and with grass only on the embankment. */ flatOnly = false,
  ) =>
    inValley(new MeshStandardMaterial({ map: null, normalMap: t.asphalt_n, roughness: 0.95 }), c, {
      keyName,
      uniforms: u({ tAsph: t.asphalt, tGrass: t.meadow, ...(flatOnly ? { tMap: v.mapView } : {}) }),
      fragment: `uniform sampler2D tAsph, tGrass${flatOnly ? ', tMap' : ''}; float vEdge = 0.0, vLine = 0.0;`,
      color: `{
      vec2 q = vNormalMapUv * 2.7;${flatOnly ? ` float roofSlope = step(${(ROOF_SLOPE / 2).toFixed(1)}, vNormalMapUv.x); q.x -= roofSlope * ${(ROOF_SLOPE * 2.7).toFixed(1)};` : ''} float x = ${flatOnly ? 'q.x' : 'q.x - 3.0'}, s = q.y; // meters: across and along
      vec4 a = texture2D(uNoise, vec2(x, s) / 41.0), b = texture2D(uNoise, vec2(x, s) / 6.1), e = texture2D(uNoise, vec2(x, s) / 1.7);
      vec3 col = mix(texture2D(tAsph, vNormalMapUv).rgb, texture2D(tAsph, vNormalMapUv.yx * 0.61 + 0.3).rgb, smoothstep(0.35, 0.65, a.g));
      col = pow(col, vec3(1.02)) * vec3(0.80, 0.80, 0.81); // on these roads it's dark grey, not tan
      float trainerLabel = ${flatOnly ? '0.25' : 'exp(-pow((abs(abs(x) - 1.55) - 0.72) / 0.34, 2.0))'}; // polished, lighter wheel tracks
      col *= 0.90 + 0.13 * trainerLabel + 0.30 * (a.r - 0.5) + 0.16 * (b.r - 0.5);
      float repair = smoothstep(0.66, 0.68, texture2D(uNoise, floor(vec2(x * 0.5, s / 7.0)) / 37.0).a) * smoothstep(0.02, 0.05, fract(x * 0.5)) * smoothstep(0.005, 0.015, fract(s / 7.0));
      col = mix(col, col * vec3(0.60, 0.61, 0.64), repair * ${flatOnly ? '0.22' : '0.8'});
      float stamp = 1.0 - smoothstep(0.010, 0.020, abs(x + 0.16 * sin(s * 0.13) + (b.g - 0.5) * 0.5 - 1.1)); col *= 1.0 - 0.55 * stamp * smoothstep(0.45, 0.55, a.b);
      float spend = smoothstep(0.28, 0.62, e.g * 0.6 + b.b * 0.5);
      float strokeLine = step(fract(s / 9.0), 0.39) * (1.0 - smoothstep(0.05, 0.062, abs(x))), shore = 1.0 - smoothstep(0.045, 0.058, abs(abs(x) - 2.72));
      vLine = ${painted ? 'max(strokeLine * 0.95 * spend, shore * 0.66 * mix(0.55, 1.0, spend))' : '0.0'};
      col = mix(col, vec3(0.70, 0.69, 0.64), vLine * 0.86);
      float bor = ${flatOnly ? '(1.0 - abs(normalize(cross(dFdx(vWorld), dFdy(vWorld))).y)) * 30.0' : 'abs(x) + (b.g - 0.5) * 0.5 + (e.r - 0.5) * 0.34'}; vEdge = smoothstep(2.80, 2.96, bor)${flatOnly ? '' : ' * (1.0 - step(4500.0, s))'};
      vec3 verge = texture2D(tGrass, q / 1.9).rgb * mix(vec3(0.44, 0.41, 0.28), vec3(0.28, 0.44, 0.17), e.g);
      ${flatOnly ? '// In a village the street edge is not a grass bank but concrete; and a side street on a slope is still asphalt.\n      float apron = smoothstep(0.35, 0.6, texture2D(tMap, vWorld.xz / uSide).a); verge = mix(verge, vec3(0.235, 0.225, 0.205) * (0.75 + 0.45 * e.r), apron); vEdge = mix(vEdge, roofSlope, apron);' : ''}
      col = mix(col * (1.0 - 0.28 * smoothstep(2.3, 2.85, bor)), verge, vEdge);
      diffuseColor.rgb = col; vRough = mix(0.92 - 0.16 * trainerLabel, 0.7, vLine * 0.4);
    }`,
      normal: 'normal = normalize(mix(normal, normalize(vNormal), max(vEdge, vLine * 0.7)));',
      roughnessVal: 'roughnessFactor = vRough;',
    });

  const roadway = asphalt('roadway', true),
    footpath = asphalt('footpath', false),
    pavement = asphalt('pavement', false, true);

  const shoulder = inValley(new MeshLambertMaterial(), c, {
    keyName: 'shoulder',
    uniforms: u({ tGrass: t.meadow, tLeaf: t.woodland }),
    fragment: 'uniform sampler2D tGrass, tLeaf;',
    color: `{ vec2 x = vWorld.xz; vec4 b = texture2D(uNoise, x / 9.0), e = texture2D(uNoise, x / 1.9);
      vec3 h = texture2D(tGrass, x / 1.9).rgb * mix(vec3(0.27, 0.46, 0.17), vec3(0.45, 0.50, 0.25), b.r), g = texture2D(tLeaf, x / 1.7).rgb * vec3(0.70, 0.60, 0.48);
      diffuseColor.rgb = mix(h, g, smoothstep(0.54, 0.72, b.g * 0.6 + e.g * 0.45)) * (0.8 + 0.4 * e.r); }`,
  });

  const wall = inValley(new MeshLambertMaterial({ map: t.wall, normalMap: t.wall_n, side: DoubleSide }), c, {
    keyName: 'wall',
    uniforms: u({ tMoss: t.moss }),
    fragment: 'uniform sampler2D tMoss;',
    color: `{ float v = vMapUv.y * 1.9; vec4 b = texture2D(uNoise, vMapUv * 0.23), e = texture2D(uNoise, vMapUv * 0.9);
      vec3 mossMix = texture2D(tMoss, vMapUv * 0.8).rgb * vec3(0.95, 1.0, 0.72);
      float descends = abs(v - ${CROWN_GEAR.toFixed(1)}), measured = step(40.0, v), foot = measured > 0.5 ? 0.8 : v;
      float m = smoothstep(0.40, 0.70, b.r * 0.55 + e.g * 0.35 + mix(smoothstep(0.75, 1.5, v) * 0.36 + (1.0 - smoothstep(0.1, 0.55, v)) * 0.20, (1.0 - smoothstep(0.05, 0.55, descends)) * 0.30 - 0.05, measured));
      diffuseColor.rgb = mix(diffuseColor.rgb * vec3(1.28, 1.22, 1.12), mossMix, m * 0.86) * (0.72 + 0.5 * b.g) * (0.55 + 0.45 * smoothstep(0.15, 0.7, foot)); }`,
  });

  const metal = inValley(new MeshStandardMaterial({ color: 0x9da3a4, metalness: 0.35, roughness: 0.55, side: DoubleSide }), c, {
    keyName: 'metal',
    color: `{ vec4 b = texture2D(uNoise, vec2(vWorld.x + vWorld.z, vWorld.y * 3.0) / 3.3); diffuseColor.rgb *= 0.72 + 0.42 * b.r; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.23, 0.13), smoothstep(0.62, 0.82, b.g) * 0.6); }`,
  });
  const plain = (keyName: string, color: number, esc: number) =>
    inValley(new MeshLambertMaterial({ color }), c, {
      keyName,
      color: `{ vec4 b = texture2D(uNoise, vWorld.xz / ${esc.toFixed(2)}), e = texture2D(uNoise, vWorld.xz / 1.1); diffuseColor.rgb *= 0.70 + 0.35 * b.r + 0.35 * e.a; }`,
    });
  // Two scales rotated against each other, so the repetition isn't seen from the air; the ripple fades out in the distance, where it only produced dots.
  const river = inValley(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.22, metalness: 0 }), c, {
    keyName: reflection ? 'river-ultra' : 'river',
    ...(reflection && { uniforms: reflection.uniforms }),
    color: `{ vec2 p = vWorld.xz; float n1 = texture2D(uNoise, p / 211.0).r, n2 = texture2D(uNoise, vec2(p.y, -p.x) / 67.0 + n1 * 0.35).g, n3 = texture2D(uNoise, vec2(p.x * 0.8 + p.y * 0.6, p.y * 0.8 - p.x * 0.6) / 11.0 + vec2(uFlow * 0.012)).b;
      float lowPart = smoothstep(0.40, 0.72, n1 * 0.5 + n2 * 0.5); diffuseColor.rgb = mix(vec3(0.030, 0.052, 0.045), vec3(0.105, 0.115, 0.078), lowPart * 0.8) * (0.9 + 0.2 * n3);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.52, 0.55, 0.54), smoothstep(0.55, 0.75, lowPart) * smoothstep(0.60, 0.74, n3) * 0.5);
      // Water within a meter of elevation is the sea or an estuary: bluish green and with no pebbles showing.
      float sea = 1.0 - smoothstep(0.4, 1.2, vWorld.y); diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.020, 0.070, 0.085), vec3(0.045, 0.125, 0.130), n1 * 0.6 + n2 * 0.4) * (0.85 + 0.3 * n3), sea); }`,
    normal:
      'normal = normalize(normal + (texture2D(uNoise, vWorld.xz / 3.1 + vec2(uFlow * 0.05)).rgb - 0.5) * 0.35 * exp(-distance(vWorld, cameraPosition) / 45.0));',
    final: `{ float a = max(0.0, normalize(cameraPosition - vWorld).y); float gleam = texture2D(uNoise, vec2(vWorld.x + vWorld.z, vWorld.x - vWorld.z) / 19.0 + vec2(uFlow * 0.006)).b;
      vec3 sky = mix(vec3(0.045, 0.062, 0.050), vec3(0.15, 0.19, 0.20), smoothstep(0.42, 0.72, gleam)); // in the valley the water mostly reflects hillside, with glints of sky; at sea, sky
      sky = mix(sky, vec3(0.36, 0.47, 0.55), 1.0 - smoothstep(0.4, 1.2, vWorld.y));
      // Facing the low sun, the whole river burned out to white: it glints in flashes, not like a sheet.
      float light = dot(gl_FragColor.rgb, vec3(0.3, 0.6, 0.1)), spark = smoothstep(0.34, 0.52, texture2D(uNoise, vWorld.xz / 2.3 + vec2(uFlow * 0.03)).g * texture2D(uNoise, vWorld.zx / 37.0 - vec2(uFlow * 0.004)).r * 1.3) * exp(-distance(vWorld, cameraPosition) / 120.0); gl_FragColor.rgb *= min(1.0, (mix(0.17, 0.055, smoothstep(0.4, 1.2, vWorld.y)) + 1.3 * spark) / max(light, 1e-3));
      ${reflection ? 'vec3 r = reflect(normalize(vWorld - cameraPosition), inverseTransformDirection(normal, viewMatrix)); r.y = abs(r.y) + 0.02; sky = mix(sky, mirror(normalize(r), 1.5), uMirror);' : ''}
      gl_FragColor.rgb = mix(gl_FragColor.rgb, sky, 0.06 + 0.50 * pow(1.0 - a, 3.0)); }`,
    fragment: `uniform float uTime; \n#define uFlow uTime\n${reflection ? MIRROR : ''}`,
  });

  const house = inValley(new MeshLambertMaterial(), c, {
    keyName: reflection ? 'house-ultra' : 'house',
    uniforms: { ...u({ tPlaster: t.plaster, tRoofTile: t.roofTile, tWall: t.wall, tBackgrounds: t.backgrounds }), ...reflection?.uniforms },
    ...(reflection ? facadeUltra() : { vertex: VERTEX, fragment: FUNCTIONS, final: 'gl_FragColor.rgb += vEmissive;' }),
    color: 'diffuseColor.rgb = facade();',
  });

  const paintwork = new MeshLambertMaterial({ color: 0xc9c6ba, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  // Ground decals of a detailed street (`world/pavimento.ts`): aCasa carries what it is, where it starts and its seed.
  const patch = inValley(
    new MeshLambertMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    c,
    {
      keyName: 'patch',
      vertex: ['attribute vec4 aHouse; flat varying vec4 vWhat; varying vec2 vGround;', 'vWhat = aHouse; vGround = uv;'],
      fragment: `flat varying vec4 vWhat; varying vec2 vGround;
      float rngP(vec2 p, float s) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973) + s * 7.13); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      vec4 leaves(vec2 p, float edge, float density, float aa) { // two rotated layers of leaves, packed tighter against the curb
        float beside = exp(-edge * 4.2), howMuch = clamp(density * (0.10 + 1.25 * beside) * (0.35 + 1.3 * texture2D(uNoise, p / 5.3).r), 0.0, 0.97), far = smoothstep(0.03, 0.12, aa); vec3 col = vec3(0.24, 0.13, 0.035); float a = 0.0;
        for (int k = 0; k < 2; k++) { float g = 0.105 + 0.02 * float(k); vec2 q = p / g + float(k) * 17.3, i = floor(q), f = fract(q) - 0.5; float r = rngP(i, 1.0 + float(k)), w = rngP(i, 5.0) * 6.283; f += (vec2(rngP(i, 2.0), rngP(i, 3.0)) - 0.5) * 0.3; f = mat2(cos(w), -sin(w), sin(w), cos(w)) * f; float shape = smoothstep(0.05, -0.05, length(vec2(f.x * (1.7 + 1.2 * f.y), f.y)) - 0.36), exists = step(r, howMuch) * shape; vec3 h = mix(vec3(0.42, 0.25, 0.04), vec3(0.20, 0.075, 0.025), rngP(i, 4.0)) * (0.75 + 0.5 * rngP(i, 6.0)); col = mix(col, h, exists); a = max(a, exists); }
        return vec4(mix(col, vec3(0.26, 0.145, 0.04), far), mix(a, howMuch * 0.42, far)); }`,
      color: `{ vec2 p = vGround; float what = floor(vWhat.x + 0.5), s = vWhat.w, aa = max(fwidth(p.x), fwidth(p.y)); vec4 b = texture2D(uNoise, vWorld.xz / 1.7), e = texture2D(uNoise, vWorld.xz / 0.37); vec2 q = p - vWhat.yz; vec3 col = vec3(0.1); float al = 0.0;
      if (what < 0.5) { vec2 r = q - 0.33; float d = length(r), crop_tile = max(smoothstep(0.30, 0.42, abs(fract(r.x / 0.062) - 0.5)), smoothstep(0.30, 0.42, abs(fract(r.y / 0.062) - 0.5))); col = mix(vec3(0.085, 0.08, 0.075), vec3(0.15, 0.135, 0.12), crop_tile * (1.0 - smoothstep(0.01, 0.04, aa))) * (0.8 + 0.4 * b.r); col = mix(col, vec3(0.03), smoothstep(0.012, 0.0, abs(d - 0.275))); al = smoothstep(0.33, 0.33 - max(aa, 0.006), d); }
      else if (what < 1.5) { vec2 r = abs(q - 0.22); float d = max(r.x, r.y); col = mix(vec3(0.17, 0.165, 0.155), vec3(0.11, 0.10, 0.095), step(0.5, s)) * (0.8 + 0.4 * b.r) * (1.0 - 0.35 * step(0.5, fract((q.x + q.y) / 0.05)) * (1.0 - smoothstep(0.01, 0.03, aa))); col = mix(col, vec3(0.03), smoothstep(0.012, 0.0, abs(d - 0.19))); al = 0.95; }
      else if (what < 2.5) { col = mix(vec3(0.012), vec3(0.12, 0.115, 0.11), max(step(0.55, fract(q.y / 0.075)), step(0.42, abs(q.x / 0.33 - 0.5)))) * (0.8 + 0.4 * b.r); al = 0.97; }
      else if (what < 3.5) { float bor = 0.0; col = mix(vec3(0.034, 0.035, 0.038), vec3(0.075, 0.075, 0.078), step(0.55, s)) * (0.7 + 0.35 * b.r + 0.35 * e.r); al = 0.62; }
      else { vec4 h = leaves(p, s > 0.0 ? vWhat.y + 1.24 - p.x : p.x - vWhat.y, abs(s), aa); col = h.rgb; al = h.a; }
      diffuseColor = vec4(col, al); }`,
    },
  );

  return {
    numbers: createNumbers(c),
    ground,
    roadway,
    footpath,
    pavement,
    paintwork,
    patch,
    shoulder,
    wall,
    metal,
    river,
    house,
    sidewalk: inValley(new MeshLambertMaterial({ color: 0x8f8c85 }), c, {
      keyName: 'sidewalk',
      color: `{ vec4 b = texture2D(uNoise, vWorld.xz / 5.0), e = texture2D(uNoise, vWorld.xz / 1.1), z = texture2D(uNoise, floor(vWorld.xz / 90.0) / 23.0); vec2 q = vWorld.xz / 0.4, a = abs(fract(q) - 0.5), f = fwidth(q);
      float joint = max(smoothstep(0.47 - f.x, 0.5, a.x), smoothstep(0.47 - f.y, 0.5, a.y)) * (1.0 - smoothstep(0.15, 0.5, max(f.x, f.y)));
      vec3 slab = mix(vec3(1.0), vec3(1.10, 0.80, 0.70), step(0.86, z.g) * 0.5); // cement and grey paving slab; the reddish one is the exception
      diffuseColor.rgb *= slab * (0.70 + 0.30 * b.r + 0.30 * e.a) * (1.0 - 0.30 * joint); }`,
    }),
    ballast: inValley(new MeshLambertMaterial(), c, {
      keyName: 'ballast',
      uniforms: u({ tStone: t.woodland }),
      fragment: 'uniform sampler2D tStone;',
      color: `{ float far = smoothstep(18.0, 70.0, distance(vWorld, cameraPosition)); vec3 q = mix(texture2D(tStone, vWorld.xz / 1.1).rgb, texture2D(tStone, vWorld.xz / 1.1, 9.0).rgb, far * 0.9); vec2 g = vec2(vWorld.x * 0.8 + vWorld.z * 0.6, vWorld.z * 0.8 - vWorld.x * 0.6); float l = dot(q, vec3(0.34, 0.45, 0.21)) * (0.82 + 0.36 * texture2D(uNoise, g / 29.0).r); vec4 b = mix(texture2D(uNoise, vWorld.xz / 7.0), texture2D(uNoise, g / 47.0), 0.25 + 0.5 * far); diffuseColor.rgb = mix(vec3(l) * vec3(0.98, 0.88, 0.76), vec3(0.10, 0.13, 0.05), smoothstep(0.58, 0.75, b.g) * 0.7) * 0.95; }`,
    }),
    rail: new MeshStandardMaterial({ color: 0x6e5a4b, metalness: 0.6, roughness: 0.5 }),
  };
}
export type Materials = ReturnType<typeof createMaterials>;
