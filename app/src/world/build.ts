import { COLUMNS, ROWS_N, type Plate } from './groundFloors';
import { GROUND_FLOOR, house, Houses, WALL, type Edificio } from './houses';
import { thing, type Thing } from './props';
import { pave } from './pavement';
import { refine, ribbons, sheetFlow, shoreline } from './flow';

/** Geometry of a 500 m chunk from its data. Pure: runs in a worker and is tested without graphics.
 *  Everything is relative to the chunk's northwest corner: 16 km from the origin, absolute coordinates would make the image jitter. */
export const SIDE = 500,
  NODES = 111,
  MARGIN = 5,
  STEP = 5,
  COVER_CELLS = 200,
  COVER_STEP = 2.5;
export const GROUND = { meadow: 0, woodland: 1, scrub: 2, water: 3, built: 4, roadway: 5, edge: 6 } as const;
type P3 = [number, number, number];
/** Species and their weight. */
export type Mix = [species: number, weight: number][];
export type Roadway = {
  id: string;
  kind: string;
  width: number;
  bridge: boolean;
  tunnel: boolean;
  s: number;
  points: P3[];
  right: string;
  left: string;
  /** Painted lines: 0 none, 1 dashed center line, 2 solid center line. Without it, old route. */ swatch?: string;
  /** 1 where the street is detailed: manhole covers, leaves, patches. */ detailed?: string;
};
/** m, solid parapet; q, guardrail; b, railing; v, fence; c, wall holding up the hillside. */
export type Edge = { t: 'm' | 'q' | 'b' | 'v' | 'c'; p: P3[]; h: number[] };
export type SceneObjects = {
  base: number;
  near: boolean;
  /** Tree mixes that `forest` points to. */ forests?: Mix[];
  roadways?: Roadway[];
  streets?: {
    id: number;
    kind: string;
    width: number;
    points: P3[];
    bridge?: boolean;
    /** Only on bridges: 2 where that side has a railing. Without them, everything. */ right?: string;
    left?: string;
    /** Already included in `asphalt`. */ joined?: boolean;
  }[];
  /** Single surface of streets, junctions and roundabouts. */ asphalt?: { v: number[]; i: number[] };
  /** Tall retaining walls, with their height at each point. */ walls?: { p: P3[]; h: number[] }[];
  /** What is really next to the roadway, measured by laser: the foot and its height at each point, with the roadway on the left. */ edges?: Edge[];
  /** Rivers with their shore. */ water?: { v: number[]; i: number[] };
  islands?: { points: P3[] }[];
  /** Painted stripes: four corners each. */ marks?: P3[][];
  tracksList?: { id: string; points: P3[]; bridge?: boolean }[];
  /** Train tunnel mouths: point, inward direction and width of the opening. */ mouths?: { p: P3; d: [number, number]; width: number }[];
  rivers?: { id: number; kind: string; points: P3[] }[];
  buildings?: Edificio[];
  things?: Thing[];
  signs?: { txt: string; k?: string; p: P3; r: number; w: number }[];
};
export type ChunkData = {
  keyName: string;
  heights: Uint16Array;
  landCover: Uint8Array;
  /** Tree height measured by laser, every 5 m and in quarters of a meter. Without it, old route. */ canopy?: Uint8Array | undefined;
  /** Which forest there is every 10 m, according to the Forest Map: 0, none; otherwise 1 plus its place in `objects.forests`. */ forest?:
    Uint8Array | undefined;
  objects: SceneObjects;
  /** x, z of the route every 10 m, near the chunk */ centerline: Float32Array;
};
export type MeshPart = {
  pos: Float32Array;
  nor: Float32Array;
  uv?: Float32Array;
  house?: Float32Array;
  facadeData?: Float32Array;
  /** Only in the water: speed towards x and z, and meters to the waterline (`flow.ts`). */ flow?: Float32Array;
  idx: Uint32Array;
  /** From here on, the coarse triangles for viewing from afar. */ far?: number;
  /** The first ones, which are enough from afar: the rest are eaves, bay windows and chimneys. */ basic?: number;
};
export type Batch = { shape: number; matrices: Float32Array; tints: Float32Array; centre: [number, number, number]; radius: number };
export type Part =
  | 'ground'
  | 'roadway'
  | 'footpath'
  | 'sidewalk'
  | 'shoulder'
  | 'wall'
  | 'guardrail'
  | 'posts'
  | 'streets'
  | 'marks'
  | 'ballast'
  | 'rails'
  | 'river'
  | 'buildings'
  | 'patches'
  | 'numbers';
export type ChunkParts = {
  keyName: string;
  meshes: Partial<Record<Part, MeshPart>>;
  /** `TREE` numbers per tree: x, y, z, rotation, width, height, species, r, g, b */ trees: Float32Array;
  verge: Batch[];
  roof: number;
  ground: number;
};
export const TREE = 10;

export const corner = (keyName: string): [number, number] => {
  const [c, f] = keyName.split('_').map(Number) as [number, number];
  return [c * SIDE, f * SIDE];
};

// ---------- randomness by position ----------
/** Randomness comes from the place, not the order: adding a house does not change any of the other trees. */
export function rngAt(x: number, z: number, salVal = 0): () => number {
  let s = Math.imul(Math.round(x * 2), 374761393) ^ Math.imul(Math.round(z * 2), 668265263) ^ Math.imul(salVal + 1, 1274126177);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- reading ----------
export function reader(d: { heights: Uint16Array; landCover: Uint8Array; objects: { base: number } }) {
  const { heights: h, landCover: c } = d,
    b = d.objects.base;
  /** Elevation in chunk coordinates. Valid up to 25 m outside. */
  const height = (x: number, z: number) => {
    const u = Math.min(NODES - 1.001, Math.max(0, x / STEP + MARGIN)),
      v = Math.min(NODES - 1.001, Math.max(0, z / STEP + MARGIN));
    const i = Math.floor(u),
      j = Math.floor(v),
      p = u - i,
      q = v - j,
      o = j * NODES + i;
    return b + ((h[o]! * (1 - p) + h[o + 1]! * p) * (1 - q) + (h[o + NODES]! * (1 - p) + h[o + NODES + 1]! * p) * q) / 100;
  };
  /** The same over the triangles that are drawn, not smoothed between the four points: what is laid on the ground does not sink. */
  const surface = (x: number, z: number) => {
    const u = Math.min(NODES - 1.001, Math.max(0, x / STEP + MARGIN)),
      v = Math.min(NODES - 1.001, Math.max(0, z / STEP + MARGIN)),
      o = Math.floor(v) * NODES + Math.floor(u),
      p = u % 1,
      q = v % 1,
      [k, e, f] = p + q < 1 ? [h[o]!, h[o + 1]!, h[o + NODES]!] : [h[o + NODES + 1]!, h[o + NODES]!, h[o + 1]!],
      [s, t] = p + q < 1 ? [p, q] : [1 - p, 1 - q];
    return b + (k + (e - k) * s + (f - k) * t) / 100;
  };
  const ground = (x: number, z: number) =>
    c[
      Math.min(COVER_CELLS - 1, Math.max(0, Math.floor(z / COVER_STEP))) * COVER_CELLS +
        Math.min(COVER_CELLS - 1, Math.max(0, Math.floor(x / COVER_STEP)))
    ]!;
  return { height, surface, ground };
}

// ---------- meshes ----------
export class Pile {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  get n() {
    return this.pos.length / 3;
  }
  mesh(withUv = true): MeshPart | undefined {
    if (!this.idx.length) return undefined;
    return {
      pos: new Float32Array(this.pos),
      nor: this.nor.length ? new Float32Array(this.nor) : normals(this.pos, this.idx),
      idx: new Uint32Array(this.idx),
      ...(withUv && this.uv.length ? { uv: new Float32Array(this.uv) } : {}),
    };
  }
}
function normals(p: number[], idx: number[]): Float32Array {
  const n = new Float32Array(p.length);
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i]! * 3, idx[i + 1]! * 3, idx[i + 2]! * 3],
      ux = p[b]! - p[a]!,
      uy = p[b + 1]! - p[a + 1]!,
      uz = p[b + 2]! - p[a + 2]!,
      vx = p[c]! - p[a]!,
      vy = p[c + 1]! - p[a + 1]!,
      vz = p[c + 2]! - p[a + 2]!;
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx;
    for (const k of [a, b, c]) {
      n[k]! += x;
      n[k + 1]! += y;
      n[k + 2]! += z;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!) || 1;
    n[i]! /= l;
    n[i + 1]! /= l;
    n[i + 2]! /= l;
  }
  return n;
}

function rightward(l: readonly P3[]): [number, number][] {
  return l.map((q, i) => {
    // At the cut between chunks the last point may come repeated: look for the next different one, or the piece would fall on the centerline.
    let j = Math.max(0, i - 1),
      k = Math.min(l.length - 1, i + 1);
    while (j > 0 && Math.hypot(q[0] - l[j]![0], q[2] - l[j]![2]) < 0.01) j--;
    while (k < l.length - 1 && Math.hypot(q[0] - l[k]![0], q[2] - l[k]![2]) < 0.01) k++;
    const a = l[j]!,
      b = l[k]!,
      dx = b[0] - a[0],
      dz = b[2] - a[2],
      h = Math.hypot(dx, dz) || 1;
    return [-dz / h, dx / h];
  });
}
type CutProfile = readonly (readonly [lateral: number, high: number])[];
/** Sweeps a cross section along a line. A null section breaks the piece. */
export function sweep(
  m: Pile,
  l: readonly P3[],
  cut: (i: number) => CutProfile | null,
  scale = 1,
  s0 = 0,
  turned = false,
  /** Meters of texture before the first point of the section. */ u0?: (i: number) => number,
): void {
  const d = rightward(l);
  let before = -1,
    s = s0;
  l.forEach((q, i) => {
    if (i) s += Math.hypot(q[0] - l[i - 1]![0], q[2] - l[i - 1]![2]);
    const c = cut(i);
    if (!c) {
      before = -1;
      return;
    }
    const base = m.n;
    let u = u0?.(i) ?? 0;
    c.forEach(([lat, high], k) => {
      if (k) u += Math.hypot(lat - c[k - 1]![0], high - c[k - 1]![1]);
      m.pos.push(q[0] + d[i]![0] * lat, q[1] + high, q[2] + d[i]![1] * lat);
      m.uv.push(...(turned ? [s / scale, u / scale] : [u / scale, s / scale]));
    });
    if (before >= 0)
      for (let k = 0; k < c.length - 1; k++) m.idx.push(before + k, before + k + 1, base + k, before + k + 1, base + k + 1, base + k);
    before = base;
  });
}

/** What is added to the texture of the asphalt skirt so the material knows what it is. An integer: the pattern does not move. */
export const ROOF_SLOPE = 2000;
/** Surface of streets and junctions, with a skirt at its edge that covers the joint with the terrain. At chunk edges the neighbor carries on: no skirt there. */
export function extend(
  m: Pile,
  a: { v: number[]; i: number[] },
  x0: number,
  z0: number,
  roofSlope = true,
  /** Where the edge meets a bridge there is no skirt: it would cross the roadway. */ goesOn: (
    x: number,
    z: number,
    dx: number,
    dz: number,
  ) => boolean = () => false,
  /** Under a deck, a steep triangle joins the street below with the one above: it does not exist. */ fake: (
    x: number,
    z: number,
  ) => boolean = () => false,
): void {
  const n = a.v.length / 3,
    b = m.n,
    V = (k: number): P3 => [a.v[k * 3]! - x0, a.v[k * 3 + 1]!, a.v[k * 3 + 2]! - z0],
    uv = (x: number, z: number) => m.uv.push(x / 2.7, z / 2.7);
  for (let k = 0; k < n; k++) {
    const [x, y, z] = V(k);
    m.pos.push(x, y, z);
    uv(x, z);
  }
  if (!roofSlope) {
    for (const t of a.i) m.idx.push(b + t);
    return;
  }
  const sides = new Map<number, [number, number]>(),
    steep = (t: readonly [number, number, number]) => {
      const [A, B, C] = [V(t[0]), V(t[1]), V(t[2])],
        ux = B[0] - A[0],
        uy = B[1] - A[1],
        uz = B[2] - A[2],
        vx = C[0] - A[0],
        vy = C[1] - A[1],
        vz = C[2] - A[2],
        nx = uy * vz - uz * vy,
        ny = uz * vx - ux * vz,
        nz = ux * vy - uy * vx;
      return Math.hypot(nx, nz) > 0.3 * Math.abs(ny);
    };
  for (let k = 0; k < a.i.length; k += 3) {
    const t = [a.i[k]!, a.i[k + 1]!, a.i[k + 2]!] as const;
    if (steep(t) && fake((V(t[0])[0] + V(t[1])[0] + V(t[2])[0]) / 3, (V(t[0])[2] + V(t[1])[2] + V(t[2])[2]) / 3)) continue;
    m.idx.push(b + t[0], b + t[1], b + t[2]);
    for (let j = 0; j < 3; j++) {
      const p = t[j]!,
        q = t[(j + 1) % 3]!,
        c = Math.min(p, q) * n + Math.max(p, q);
      if (sides.has(c)) sides.delete(c);
      else sides.set(c, [p, q]);
    }
  }
  const shore = (u: number, w: number) =>
    (Math.abs(u) < 0.02 && Math.abs(w) < 0.02) || (Math.abs(u - SIDE) < 0.02 && Math.abs(w - SIDE) < 0.02);
  for (const [p, q] of sides.values()) {
    const A = V(p),
      B = V(q);
    if (shore(A[0], B[0]) || shore(A[2], B[2])) continue;
    const dx = B[0] - A[0],
      dz = B[2] - A[2],
      h = Math.hypot(dx, dz) || 1;
    if (goesOn((A[0] + B[0]) / 2, (A[2] + B[2]) / 2, dx / h, dz / h) || fake((A[0] + B[0]) / 2, (A[2] + B[2]) / 2)) continue;
    const ex = -dz / h,
      ez = dx / h,
      c = m.n; // outward: the triangle ends up on the right
    for (const [x, y, z] of [A, B])
      for (const [d, descends] of [
        [0, 0],
        [0.7, 0.4],
      ] as const) {
        m.pos.push(x - ex * d * -1, y - descends, z - ez * d * -1);
        m.uv.push((x + ex * d) / 2.7 + ROOF_SLOPE, (z + ez * d) / 2.7);
      }
    m.idx.push(c, c + 1, c + 2, c + 1, c + 3, c + 2);
  }
}

/** The generator smooths each stretch of track on its own, and where two meet there is a step: they are brought to the same elevation, spreading the difference over 8 points. */
export function splice(tracksList: NonNullable<SceneObjects['tracksList']>): NonNullable<SceneObjects['tracksList']> {
  const out = tracksList.map((v) => ({ ...v, points: v.points.map((q) => [...q] as P3) })),
    joints = new Map<string, { p: P3[]; finale: boolean }[]>();
  for (const { points: p } of out)
    if (p.length > 1)
      for (const finale of [false, true]) {
        const q = p[finale ? p.length - 1 : 0]!,
          k = `${Math.round(q[0] * 2)},${Math.round(q[2] * 2)}`;
        (joints.get(k) ?? joints.set(k, []).get(k)!).push({ p, finale });
      }
  for (const j of joints.values()) {
    if (j.length < 2) continue;
    const elevations = j.map(({ p, finale }) => p[finale ? p.length - 1 : 0]![1]),
      average = elevations.reduce((a, b) => a + b, 0) / j.length;
    if (Math.max(...elevations) - Math.min(...elevations) > 3) continue; // one passes over the other
    j.forEach(({ p, finale }, n) => {
      const L = Math.min(8, p.length - 1),
        d = average - elevations[n]!;
      for (let i = 0; i < L; i++) p[finale ? p.length - 1 - i : i]![1] += d * (1 - i / L);
    });
  }
  return out;
}
/** Meters added along the texture on a bridge: the asphalt material recognizes them (from 4,500, because the texture shrinks with width) and paints no grass on the edge. */
export const NO_VERGE = 9009;
const MOUTH_DEPTH = 10; // m the block goes into the hillside
/** Tunnel mouth: an ashlar block set into the hillside, with the arched opening painted black on the front. */
function trainMouth(m: Houses, p: P3, [dx, dz]: [number, number], width: number): void {
  const F = [0, 0, 0, GROUND_FLOOR.blind],
    W = width / 2 + 1.7,
    high = 7.6,
    deep = MOUTH_DEPTH,
    stone: P3 = [0.21, 0.19, 0.155],
    rim: P3 = [0.29, 0.28, 0.25],
    black: P3 = [0.006, 0.006, 0.007];
  /** a: to the right of someone entering; f: meters inward; y above the track. */
  const V = (a: number, f: number, y: number, u = a, v = y) => [p[0] - dz * a + dx * f, p[1] + y, p[2] + dx * a + dz * f, u, v] as const,
    front: P3 = [-dx, 0, -dz],
    R = width / 2 - 0.35,
    startup = Math.max(2.4, 5.7 - R * 0.8),
    N = 10;
  /** The material is only visible from the front: points are ordered according to the normal. */
  const face = (v: ReturnType<typeof V>[], n: P3, tint: P3, wall: number) => {
    const [a, b, c] = v as [ReturnType<typeof V>, ReturnType<typeof V>, ReturnType<typeof V>],
      ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2],
      wx = c[0] - a[0],
      wy = c[1] - a[1],
      wz = c[2] - a[2];
    const side = (uy * wz - uz * wy) * n[0] + (uz * wx - ux * wz) * n[1] + (ux * wy - uy * wx) * n[2];
    m.face(side < 0 ? [...v].reverse() : v, n, tint, wall, F);
  };
  face([V(-W, 0, -1.8), V(-W, 0, high), V(W, 0, high), V(W, 0, -1.8)], front, stone, WALL.stone);
  for (const s of [-1, 1])
    face(
      [V(s * W, 0, -1.8, 0), V(s * W, 0, high, 0), V(s * W, deep, high, deep), V(s * W, deep, -1.8, deep)],
      [-dz * s, 0, dx * s],
      stone,
      WALL.stone,
    );
  face([V(-W, 0, high, 0, 0), V(-W, deep, high, 0, 1), V(W, deep, high, 1, 1), V(W, 0, high, 1, 0)], [0, 1, 0], rim, WALL.plain);
  // Impost: a molding that projects over the arch.
  face(
    [V(-W - 0.2, -0.3, high - 0.5), V(-W - 0.2, -0.3, high + 0.15), V(W + 0.2, -0.3, high + 0.15), V(W + 0.2, -0.3, high - 0.5)],
    front,
    rim,
    WALL.plain,
  );
  face(
    [V(-W - 0.2, -0.3, high + 0.15), V(-W - 0.2, 0.4, high + 0.15), V(W + 0.2, 0.4, high + 0.15), V(W + 0.2, -0.3, high + 0.15)],
    [0, 1, 0],
    rim,
    WALL.plain,
  );
  const arch = (r: number, a: number) => startup + (5.7 - startup + r - R) * Math.sqrt(Math.max(0, 1 - (a / r) ** 2));
  for (const [r, f, t] of [
    [R + 0.45, -0.05, rim],
    [R, -0.1, black],
  ] as const)
    for (let k = 0; k < N; k++) {
      const a = -r * Math.cos((k / N) * Math.PI),
        b = -r * Math.cos(((k + 1) / N) * Math.PI);
      face([V(a, f, -1.8), V(a, f, arch(r, a)), V(b, f, arch(r, b)), V(b, f, -1.8)], front, t, WALL.plain);
    }
}
/** Plan distance to the railway, or Infinity beyond 8 m. The 8 m cells avoid walking all of it for every footprint. */
function toTrack(o: SceneObjects, x0: number, z0: number): (x: number, z: number) => number {
  const bucket = new Map<number, number[][]>(),
    K = (a: number, b: number) => (Math.floor(a / 8) + 20) * 1000 + Math.floor(b / 8) + 20;
  for (const { points: p } of o.tracksList ?? [])
    for (let i = 1; i < p.length; i++) {
      const s = [p[i - 1]![0] - x0, p[i - 1]![2] - z0, p[i]![0] - x0, p[i]![2] - z0],
        n = Math.max(1, Math.ceil(Math.hypot(s[2]! - s[0]!, s[3]! - s[1]!) / 4)),
        already = new Set<number>();
      for (let k = 0; k <= n; k++) {
        const q = K(s[0]! + ((s[2]! - s[0]!) * k) / n, s[1]! + ((s[3]! - s[1]!) * k) / n);
        if (!already.has(q)) {
          already.add(q);
          (bucket.get(q) ?? bucket.set(q, []).get(q)!).push(s);
        }
      }
    }
  return (x, z) => {
    let a = Infinity;
    if (bucket.size)
      for (const u of [-8, 0, 8])
        for (const v of [-8, 0, 8])
          for (const [ax, az, bx, bz] of bucket.get(K(x + u, z + v)) ?? []) {
            const dx = bx! - ax!,
              dz = bz! - az!,
              t = Math.max(0, Math.min(1, ((x - ax!) * dx + (z - az!) * dz) / (dx * dx + dz * dz || 1)));
            a = Math.min(a, Math.hypot(ax! + dx * t - x, az! + dz * t - z));
          }
    return a <= 8 ? a : Infinity;
  };
}
/** The terrain mesh has a point every 5 m and the track follows its own elevation: where it pokes through the ballast, it is lowered. Next to a street it is left alone, or the street would hang in the air. */
export function flatten(d: { heights: Uint16Array; objects: SceneObjects }, x0: number, z0: number): Uint16Array {
  const o = d.objects;
  if (!o.tracksList?.length) return d.heights;
  const h = d.heights.slice(),
    streets = [...(o.roadways ?? []), ...(o.streets ?? [])].flatMap((c) =>
      c.points.map((q) => [q[0] - x0, q[2] - z0, c.width / 2 + 5.5] as const),
    ),
    beside = new Map<number, boolean>();
  for (const { points: p, bridge } of o.tracksList)
    if (!bridge)
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1]!,
          b = p[i]!,
          n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 2));
        for (let k = 0; k <= n; k++) {
          const x = a[0] + ((b[0] - a[0]) * k) / n - x0,
            y = a[1] + ((b[1] - a[1]) * k) / n,
            z = a[2] + ((b[2] - a[2]) * k) / n - z0,
            u = Math.round(x / STEP) + MARGIN,
            v = Math.round(z / STEP) + MARGIN,
            cap = Math.round((y - 0.35 - o.base) * 100);
          for (let f = v - 2; f <= v + 2; f++)
            for (let c = u - 2; c <= u + 2; c++) {
              if (f < 0 || c < 0 || f >= NODES || c >= NODES) continue;
              const q = f * NODES + c,
                nx = (c - MARGIN) * STEP,
                nz = (f - MARGIN) * STEP;
              if (h[q]! <= cap || h[q]! - cap > 250 || Math.hypot(nx - x, nz - z) > 6.5) continue;
              let j = beside.get(q);
              if (j === undefined) beside.set(q, (j = streets.some(([cx, cz, m]) => Math.hypot(cx - nx, cz - nz) < m)));
              if (!j) h[q] = Math.max(0, cap);
            }
        }
      }
  return h;
}

/** Pebble shore over the map line: the terrain, with a point every 5 m, cut the water into sawteeth. */
export function moveAside(m: Pile, a: { v: number[]; i: number[] }, x0: number, z0: number): void {
  const n = a.v.length / 3,
    V = (k: number): P3 => [a.v[k * 3]! - x0, a.v[k * 3 + 1]!, a.v[k * 3 + 2]! - z0],
    sides = new Map<number, [number, number]>(),
    keyName = (k: number) => `${Math.round(a.v[k * 3]! * 20)},${Math.round(a.v[k * 3 + 2]! * 20)}`,
    one = new Map<string, number>(),
    id = Array.from({ length: n }, (_, k) => {
      const c = keyName(k);
      if (!one.has(c)) one.set(c, k);
      return one.get(c)!;
    });
  for (let k = 0; k < a.i.length; k += 3)
    for (let j = 0; j < 3; j++) {
      const p = id[a.i[k + j]!]!,
        q = id[a.i[k + ((j + 1) % 3)]!]!,
        c = Math.min(p, q) * n + Math.max(p, q);
      if (p === q) continue;
      if (sides.has(c)) sides.delete(c);
      else sides.set(c, [p, q]);
    }
  const edge = (u: number, w: number) =>
      (Math.abs(u) < 0.05 && Math.abs(w) < 0.05) || (Math.abs(u - SIDE) < 0.05 && Math.abs(w - SIDE) < 0.05),
    outside = new Map<number, [number, number]>(),
    goodSamples: [number, number][] = [];
  for (const [p, q] of sides.values()) {
    const A = V(p),
      B = V(q);
    if (edge(A[0], B[0]) || edge(A[2], B[2])) continue;
    const dx = B[0] - A[0],
      dz = B[2] - A[2],
      h = Math.hypot(dx, dz);
    if (h < 0.05) continue;
    goodSamples.push([p, q]);
    for (const k of [p, q]) {
      const f = outside.get(k) ?? [0, 0];
      outside.set(k, [f[0] - dz / h, f[1] + dx / h]);
    }
  }
  const done = new Map<number, number>(),
    PROFILE = [
      [-7.5, -0.4],
      [-5, 0.1],
      [-1, 0.75],
      [4, 0.9],
    ] as const;
  const point = (k: number) => {
    let b = done.get(k);
    if (b === undefined) {
      done.set(k, (b = m.n));
      const [x, y, z] = V(k),
        f = outside.get(k)!,
        h = Math.hypot(...f) || 1;
      for (const [d, high] of PROFILE) {
        m.pos.push(x + (f[0] / h) * d, y + high, z + (f[1] / h) * d);
        m.uv.push(x + (f[0] / h) * d, z + (f[1] / h) * d);
      }
    }
    return b;
  };
  for (const [p, q] of goodSamples) {
    const A = point(p),
      B = point(q);
    for (let k = 0; k < 3; k++) m.idx.push(A + k, A + k + 1, B + k, A + k + 1, B + k + 1, B + k);
  }
}

/** The mesh has a point every 5 m: between a high road and the track beside it a ramp appears that covers the ballast in sawteeth. Here we find which cells
 *  it crosses, meter by meter, and how far down the ground must go: a flat bed and a nearly vertical bank on each side. */
export function fitIn(
  d: { heights: Uint16Array; objects: SceneObjects },
  x0: number,
  z0: number,
): { gridCells: Set<number>; elevation: (x: number, z: number) => number } | null {
  const tracksList = (d.objects.tracksList ?? []).filter((v) => !v.bridge && v.points.length > 1);
  if (!tracksList.length) return null;
  const { height } = reader({ heights: d.heights, landCover: new Uint8Array(0), objects: d.objects }),
    cap = new Map<number, number>(),
    K = (x: number, z: number) => (z + 10) * 2000 + x + 10,
    FLAT = 2.7,
    FALL_TIME = 4,
    R = 5;
  for (const { points: p } of tracksList)
    for (let i = 1; i < p.length; i++) {
      const [ax, ay, az] = [p[i - 1]![0] - x0, p[i - 1]![1], p[i - 1]![2] - z0],
        [bx, by, bz] = [p[i]![0] - x0, p[i]![1], p[i]![2] - z0],
        dx = bx - ax,
        dz = bz - az,
        l2 = dx * dx + dz * dz || 1;
      for (let z = Math.max(-1, Math.ceil(Math.min(az, bz) - R)); z <= Math.min(SIDE + 1, Math.max(az, bz) + R); z++)
        for (let x = Math.max(-1, Math.ceil(Math.min(ax, bx) - R)); x <= Math.min(SIDE + 1, Math.max(ax, bx) + R); x++) {
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)),
            e = Math.hypot(ax + dx * t - x, az + dz * t - z);
          if (e > R) continue;
          const y = ay + (by - ay) * t - 0.3 + Math.max(0, e - FLAT) * FALL_TIME,
            k = K(x, z),
            v = cap.get(k);
          if (v === undefined || y < v) cap.set(k, y);
        }
    }
  const gridCells = new Set<number>(),
    descends = new Map<number, number>();
  for (const [k, y] of cap) {
    const x = (k % 2000) - 10,
      z = Math.floor(k / 2000) - 10,
      h = height(x, z);
    if (y > h - 0.05 || h - y > 9) continue;
    descends.set(k, y);
    for (const u of [x, x - 1])
      for (const v of [z, z - 1])
        if (x >= 0 && z >= 0 && x <= SIDE && z <= SIDE && u >= 0 && v >= 0 && u < SIDE && v < SIDE)
          gridCells.add(Math.floor(v / STEP) * 1000 + Math.floor(u / STEP));
  }
  if (!gridCells.size) return null;
  const en = (x: number, z: number) => descends.get(K(x, z)) ?? height(x, z);
  return {
    gridCells,
    elevation: (x, z) => {
      const u = Math.floor(x),
        v = Math.floor(z),
        p = x - u,
        q = z - v;
      return (
        (en(u, v) * (1 - p) + (p ? en(u + 1, v) * p : 0)) * (1 - q) +
        (q ? (en(u, v + 1) * (1 - p) + (p ? en(u + 1, v + 1) * p : 0)) * q : 0)
      );
    },
  };
}

const FINE = 130,
  MID = 330; // m from the route with a 5 and 10 m mesh; the rest, 25
/** Chunk terrain in four 250 m blocks, each with its own detail and a skirt covering the joint with the neighbor.
 *  It carries two sets of triangles over the same points: the fine one, and another every 25 m for when the chunk is far away. */
function terrain(d: ChunkData, dist: (x: number, z: number, m: number) => number, drawer: ReturnType<typeof fitIn> = null): MeshPart {
  const m = new Pile(),
    h = d.heights,
    H = (f: number, c: number) =>
      h[Math.min(NODES - 1, Math.max(0, f)) * NODES + Math.min(NODES - 1, Math.max(0, c))]! / 100 + d.objects.base;
  const thickOnes: number[] = [];
  for (const fz of [0, 50])
    for (const fx of [0, 50]) {
      const near = dist((fx + 25) * STEP, (fz + 25) * STEP, 125),
        jump = near < FINE ? 1 : near < MID ? 2 : 5,
        k = 50 / jump + 1,
        base = m.n,
        descends = jump === 5 ? 30 : 12,
        from = 5 / jump,
        whole = Number.isInteger(from) ? from : 5;
      for (let i = 0; i < k; i++)
        for (let j = 0; j < k; j++) {
          const f = fz + i * jump + MARGIN,
            c = fx + j * jump + MARGIN,
            dx = (H(f, c - jump) - H(f, c + jump)) / (2 * jump * STEP),
            dz = (H(f - jump, c) - H(f + jump, c)) / (2 * jump * STEP),
            l = Math.hypot(dx, 1, dz);
          m.pos.push((c - MARGIN) * STEP, H(f, c), (f - MARGIN) * STEP);
          m.nor.push(dx / l, 1 / l, dz / l);
          if (i < k - 1 && j < k - 1 && !(jump === 1 && drawer?.gridCells.has((fz + i) * 1000 + fx + j))) {
            const a = base + i * k + j;
            m.idx.push(a, a + k, a + 1, a + 1, a + k, a + k + 1);
          }
        }
      if (jump === 1 && drawer)
        for (let i = 0; i < 50; i++)
          for (let j = 0; j < 50; j++)
            if (drawer.gridCells.has((fz + i) * 1000 + fx + j)) {
              // the cell, split into one-meter squares
              const b = m.n;
              for (let v = 0; v <= STEP; v++)
                for (let u = 0; u <= STEP; u++) {
                  const x = (fx + j) * STEP + u,
                    z = (fz + i) * STEP + v,
                    Y = drawer.elevation,
                    dx = Y(x - 0.5, z) - Y(x + 0.5, z),
                    dz = Y(x, z - 0.5) - Y(x, z + 0.5),
                    l = Math.hypot(dx, 1, dz);
                  m.pos.push(x, Y(x, z), z);
                  m.nor.push(dx / l, 1 / l, dz / l);
                }
              for (let v = 0; v < STEP; v++)
                for (let u = 0; u < STEP; u++) {
                  const a = b + v * (STEP + 1) + u,
                    q = STEP + 1;
                  m.idx.push(a, a + q, a + 1, a + 1, a + q, a + q + 1);
                }
            }
      for (let i = 0; i < k - 1; i += whole)
        for (let j = 0; j < k - 1; j += whole) {
          const a = base + i * k + j,
            d = whole;
          thickOnes.push(a, a + d * k, a + d, a + d, a + d * k, a + d * k + d);
        }
      const edge: number[] = [];
      for (let j = 0; j < k; j++) edge.push(j);
      for (let i = 1; i < k; i++) edge.push(i * k + k - 1);
      for (let j = k - 2; j >= 0; j--) edge.push((k - 1) * k + j);
      for (let i = k - 2; i >= 0; i--) edge.push(i * k);
      const b0 = m.n;
      for (const v of edge) {
        const o = (base + v) * 3;
        m.pos.push(m.pos[o]!, m.pos[o + 1]! - descends, m.pos[o + 2]!);
        m.nor.push(m.nor[o]!, m.nor[o + 1]!, m.nor[o + 2]!);
      }
      for (let i = 0; i < edge.length - 1; i++) {
        const a = base + edge[i]!,
          b = base + edge[i + 1]!;
        m.idx.push(a, b, b0 + i, b, b0 + i + 1, b0 + i);
      }
      for (let i = 0; i < edge.length - 1; i += whole) {
        const j = Math.min(edge.length - 1, i + whole),
          a = base + edge[i]!,
          b = base + edge[j]!;
        thickOnes.push(a, b, b0 + i, b, b0 + j, b0 + i);
      }
    }
  const far = m.idx.length;
  for (const v of thickOnes) m.idx.push(v);
  return { ...m.mesh(false)!, far };
}

// ---------- plants ----------
/** The order is that of `BUILDS` (vegetation.ts) and that of `species.py` in the generator. */
export const SPECIES = {
  chestnut: 0,
  oak: 1,
  birch: 2,
  beech: 3,
  riparian: 4,
  pine: 5,
  eucalyptus: 6,
  hazel: 7,
  gorse: 8,
  planeTree: 9,
  laurel: 10,
} as const;
/** Meters of each species at scale 1, those of `vegetation.ts`. */
export const HIGH = [12.6, 11.5, 12.6, 16.3, 12.4, 17.8, 20.8, 4.5, 1.5, 12, 5.2] as const;
const CANOPY = 100,
  FOREST = 50;
/** The range each species is tinted over: the branch already has its color, this is the difference from one tree to another. */
const TINTS: [P3, P3][] = [
  [
    [0.72, 0.94, 0.74],
    [1.16, 0.98, 0.8],
  ],
  [
    [0.76, 0.92, 0.78],
    [1.12, 0.94, 0.8],
  ],
  [
    [0.84, 1.0, 0.8],
    [1.14, 1.04, 0.84],
  ],
  [
    [0.8, 1.02, 0.8],
    [1.18, 0.92, 0.78],
  ],
  [
    [0.84, 0.94, 0.84],
    [1.24, 1.12, 0.8],
  ],
  [
    [0.84, 0.9, 0.86],
    [1.12, 1.08, 0.98],
  ],
  [
    [0.86, 0.94, 0.92],
    [1.1, 1.06, 1.0],
  ],
  [
    [0.76, 0.96, 0.78],
    [1.14, 1.02, 0.82],
  ],
  [
    [0.84, 0.92, 0.8],
    [1.22, 1.08, 0.86],
  ],
  [
    [0.8, 0.98, 0.8],
    [1.12, 0.96, 0.82],
  ],
  [
    [0.88, 0.96, 0.88],
    [1.12, 1.1, 0.92],
  ],
];
/** What grows where the forest map says nothing: hedges and boundaries between meadows. No eucalyptus or pines, which are planted there. */
const HEDGE: Mix = [
  [4, 35],
  [0, 25],
  [1, 20],
  [2, 12],
  [10, 8],
];
/** A forest without a map (old routes): the mid-slope one of the mountain valleys. */
const NO_MAP: Mix = [
  [0, 50],
  [1, 20],
  [2, 18],
  [3, 7],
  [4, 5],
];
const takeOut = (m: Mix, u: number): number => {
  let q = u * m.reduce((a, b) => a + b[1], 0);
  for (const [e, p] of m) if ((q -= p) < 0) return e;
  return m[0]![0];
};
/** Species of the tree at `x`, `z` (map meters). Two in three follow their stand of about 45 m: forests come in patches, not mixed tree by tree. */
export function species(
  x: number,
  z: number,
  high: number,
  ground: number,
  riparian: boolean,
  mix: Mix | null,
  u: number,
  v: number,
): number {
  if (high < 2.5)
    return (ground === GROUND.woodland || ground === GROUND.scrub) && v < 0.55 ? SPECIES.gorse : v < 0.85 ? SPECIES.hazel : SPECIES.laurel;
  if (high < 4.6) return v < 0.7 ? SPECIES.hazel : SPECIES.laurel;
  if (ground === GROUND.built) return v < 0.7 ? SPECIES.planeTree : SPECIES.riparian;
  if (riparian && v < 0.8) return SPECIES.riparian;
  const a = Math.round((x + 14 * Math.sin(z / 23)) / 45) * 45,
    b = Math.round((z + 14 * Math.sin(x / 27)) / 45) * 45;
  return takeOut(mix ?? HEDGE, v < 0.66 ? rngAt(a, b, 9)() : u);
}
function trees(
  d: ChunkData,
  x0: number,
  z0: number,
  l: ReturnType<typeof reader>,
  dist: (x: number, z: number, m: number) => number,
  toRiver: (x: number, z: number) => number,
  train: (x: number, z: number) => number,
): Float32Array {
  const out: number[] = [],
    mapView = d.forest,
    mixes = d.objects.forests;
  const mix = (x: number, z: number, s: number): Mix | null =>
    mapView && mixes
      ? (mixes[
          mapView[Math.min(FOREST - 1, Math.max(0, Math.floor(z / 10))) * FOREST + Math.min(FOREST - 1, Math.max(0, Math.floor(x / 10)))]! -
            1
        ] ?? null)
      : s === GROUND.woodland
        ? NO_MAP
        : null;
  const c = d.canopy,
    meters = (f: number, k: number) => c![Math.min(CANOPY - 1, Math.max(0, f)) * CANOPY + Math.min(CANOPY - 1, Math.max(0, k))]! / 4;
  /** With laser data: a tree where there is canopy, and of its height. A large canopy covers several cells, so the tallest wins. */
  const ownOnes = (d.objects.roadways ?? []).filter((q) => !q.tunnel),
    treads = (x: number, z: number) =>
      ownOnes.some((q) => q.points.some((v) => Math.hypot(v[0] - x0 - x, v[2] - z0 - z) < q.width / 2 + 2.1));
  /** The laser mistakes a roof edge for canopy: no trees less than `m` meters from a wall, nor inside. */
  const boxes = (d.objects.buildings ?? []).map((e) => {
    let a = Infinity,
      b = -Infinity,
      c = Infinity,
      f = -Infinity;
    for (const [x, z] of e.footprint) {
      a = Math.min(a, x);
      b = Math.max(b, x);
      c = Math.min(c, z);
      f = Math.max(f, z);
    }
    return { a: a - x0, b: b - x0, c: c - z0, f: f - z0, p: e.footprint };
  });
  const attached = (x: number, z: number, m: number) =>
    boxes.some((q) => {
      if (x < q.a - m || x > q.b + m || z < q.c - m || z > q.f + m) return false;
      let inside = false;
      for (let i = 0, j = q.p.length - 1; i < q.p.length; j = i++) {
        const ax = q.p[i]![0] - x0,
          az = q.p[i]![1] - z0,
          bx = q.p[j]![0] - x0,
          bz = q.p[j]![1] - z0;
        if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
        const u = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2 || 1)));
        if (Math.hypot(ax + (bx - ax) * u - x, az + (bz - az) * u - z) < m) return true;
      }
      return inside;
    });
  const measuredOnes = (step: number, dmin: number, dmax: number) => {
    for (let j = Math.ceil(z0 / step); j * step < z0 + SIDE; j++)
      for (let i = Math.ceil(x0 / step); i * step < x0 + SIDE; i++) {
        const r = rngAt(i * step, j * step, step > 9 ? 1 : 0),
          x = i * step - x0 + 0.5 + r() * (step - 1),
          z = j * step - z0 + 0.5 + r() * (step - 1),
          luck = r(),
          q = r(),
          t1 = r(),
          t2 = r(),
          spin = r() * 6.283,
          t3 = r();
        if (x >= SIDE || z >= SIDE) continue;
        const f = Math.floor(z / 5),
          k = Math.floor(x / 5),
          n = step > 9 ? 1 : 0;
        let h = meters(f, k);
        for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) h = Math.max(h, meters(f + a, k + b) * (a || b ? 0.9 : 1));
        const s = l.ground(x, z);
        if (s === GROUND.roadway || s === GROUND.water || train(x, z) < 5) continue;
        if (h < 2.5) {
          // no measured canopy: scrub, and scattered bushes on slopes nobody mows
          const steepness = Math.hypot(l.height(x + 4, z) - l.height(x - 4, z), l.height(x, z + 4) - l.height(x, z - 4)) / 8;
          if (luck > (s === GROUND.woodland ? 0.4 : s === GROUND.scrub ? 0.2 : s === GROUND.meadow && steepness > 0.42 ? 0.16 : 0))
            continue;
          h = 1.0 + 1.2 * t1;
        }
        const far = dist(x, z, 0);
        if (far < dmin || far >= dmax || (far < 16 && treads(x, z))) continue;
        const beside = s === GROUND.edge || s === GROUND.built;
        if (
          (beside && h < 4) ||
          [
            [2.7, 0],
            [-2.7, 0],
            [0, 2.7],
            [0, -2.7],
          ].some(([a, b]) => l.ground(x + a!, z + b!) === GROUND.roadway)
        )
          continue;
        const raised = Math.max(meters(f - 1, k), meters(f + 1, k), meters(f, k - 1), meters(f, k + 1));
        if (h > 4 && luck > (beside ? 0.5 : h > raised * 0.85 ? 0.95 : 0.42)) continue;
        const riparian = far < 260 && toRiver(x, z) < 26,
          e = species(x + x0, z + z0, h, s, riparian, mix(x, z, s), q, r()),
          ky = Math.min(1.8, Math.max(0.3, (h * (0.92 + 0.12 * t3)) / HIGH[e]!)),
          [a, b] = TINTS[e]!;
        if (far < 420 && attached(x, z, Math.min(3.4, 0.8 + ky * 2.6))) continue;
        out.push(
          x,
          l.height(x, z) - 0.15,
          z,
          spin,
          ky * (0.86 + 0.24 * t1) * (step > 9 ? 1.35 : 1),
          ky,
          e,
          a[0] + (b[0] - a[0]) * t2,
          a[1] + (b[1] - a[1]) * t2,
          a[2] + (b[2] - a[2]) * t2,
        );
      }
  };
  if (c?.length === CANOPY * CANOPY) {
    measuredOnes(5, 0, 420);
    measuredOnes(11.5, 420, 1e9);
    return new Float32Array(out);
  }
  const plant = (step: number, dmin: number, dmax: number) => {
    // The grid is that of the whole map: neighboring chunks fit with no lines or gaps.
    for (let j = Math.ceil(z0 / step); j * step < z0 + SIDE; j++)
      for (let i = Math.ceil(x0 / step); i * step < x0 + SIDE; i++) {
        const r = rngAt(i * step, j * step, step > 9 ? 1 : 0),
          x = i * step - x0 + (r() - 0.5) * step * 0.95,
          z = j * step - z0 + (r() - 0.5) * step * 0.95,
          luck = r(),
          q = r(),
          t1 = r(),
          t2 = r(),
          spin = r() * 6.283,
          t3 = r();
        if (x < 0 || z < 0 || x >= SIDE || z >= SIDE) continue;
        const s = l.ground(x, z);
        if (s > GROUND.scrub || train(x, z) < 5) continue;
        if (luck > (s === GROUND.woodland ? 0.93 : s === GROUND.scrub ? 0.17 : 0.035)) continue;
        const far = dist(x, z, 0);
        if (far < dmin || far >= dmax) continue;
        const riparian = far < 260 && toRiver(x, z) < 26;
        const e = species(x + x0, z + z0, 9, s, riparian, mix(x, z, s), q, r()),
          k = (0.62 + 0.55 * t1) * (step > 9 ? 1.5 : 1) * (s === GROUND.woodland ? 1 : 0.72),
          [a, b] = TINTS[e]!;
        out.push(
          x,
          l.height(x, z) - 0.15,
          z,
          spin,
          k,
          k * (0.88 + 0.26 * t3),
          e,
          a[0] + (b[0] - a[0]) * t2,
          a[1] + (b[1] - a[1]) * t2,
          a[2] + (b[2] - a[2]) * t2,
        );
      }
  };
  plant(5, 0, 420);
  plant(11.5, 420, 1e9);
  return new Float32Array(out);
}

/** Grass, dry grass, fern, bramble, hazel, dead fern and gorse. */
const BUSHES: [P3, P3][] = [
  [
    [0.7, 0.86, 0.46],
    [1.0, 1.0, 0.62],
  ],
  [
    [0.85, 0.82, 0.62],
    [1.1, 1.02, 0.8],
  ],
  [
    [0.8, 0.95, 0.75],
    [1.15, 1.0, 0.8],
  ],
  [
    [0.8, 0.92, 0.8],
    [1.2, 1.1, 0.9],
  ],
  [
    [0.76, 0.96, 0.78],
    [1.14, 1.02, 0.82],
  ],
  [
    [0.85, 0.9, 0.8],
    [1.15, 1.0, 0.85],
  ],
  [
    [0.84, 0.92, 0.8],
    [1.22, 1.08, 0.86],
  ],
];
const SEGMENT = 24; // points per batch: about 48 m
function verge(
  c: Roadway,
  pts: P3[],
  x0: number,
  z0: number,
  l: ReturnType<typeof reader>,
  train: (x: number, z: number) => number,
  cover: (x: number, z: number) => boolean,
  asphalt: (x: number, z: number) => boolean,
): Batch[] {
  const out: Batch[] = [],
    M = c.width / 2;
  if (c.bridge || c.tunnel) return out;
  for (let i0 = 0; i0 < pts.length - 1; i0 += SEGMENT) {
    const m: number[][] = BUSHES.map(() => []),
      col: number[][] = BUSHES.map(() => []);
    for (let i = i0; i < Math.min(pts.length - 1, i0 + SEGMENT); i++)
      for (const s of [-1, 1]) {
        const q = pts[i]!,
          q2 = pts[i + 1]!,
          dx = q2[0] - q[0],
          dz = q2[2] - q[2],
          h = Math.hypot(dx, dz);
        if (h < 1e-3) continue;
        const nx = (-dz / h) * s,
          nz = (dx / h) * s,
          r = rngAt(q[0] + x0, q[2] + z0, s + 5),
          wall = (s > 0 ? c.right : c.left)[i] === '1',
          urban = '37'.includes((s > 0 ? c.right : c.left)[i]!),
          belowWall = (s > 0 ? c.right : c.left)[i] === '6',
          embankment = (s > 0 ? c.right : c.left)[i] === '5';
        if ((s > 0 ? c.right : c.left)[i] === '4') continue;
        const put = (f: number, lat: number, sizeScale: number) => {
          const u = r(),
            t = r(),
            spin = r() * 6.283,
            high = r(),
            tone = r(),
            x = q[0] + dx * u + nx * lat,
            z = q[2] + dz * u + nz * lat;
          if (x < 0 || z < 0 || x >= SIDE || z >= SIDE) return;
          const here = l.ground(x, z),
            outside = l.ground(x + nx * 2.5, z + nz * 2.5);
          if (
            here === GROUND.water ||
            here === GROUND.built ||
            (lat > M + 2 && here === GROUND.roadway) ||
            (lat > M && outside === GROUND.roadway) ||
            train(x, z) < (f > 2 ? 4.8 : 4) ||
            cover(x, z) ||
            asphalt(x, z)
          )
            return;
          const y = lat < M + 2.2 ? q[1] + (q2[1] - q[1]) * u - Math.max(0, (lat - M) / 2.2) * 0.2 : l.height(x, z),
            k = sizeScale * (0.65 + 0.7 * t),
            ky = k * (0.75 + 0.5 * high),
            C = Math.cos(spin) * k,
            S = Math.sin(spin) * k,
            [a, b] = BUSHES[f]!;
          m[f]!.push(C, 0, -S, 0, 0, ky, 0, 0, S, 0, C, 0, x, y - 0.03, z, 1);
          col[f]!.push(a[0] + (b[0] - a[0]) * tone, a[1] + (b[1] - a[1]) * tone, a[2] + (b[2] - a[2]) * tone);
        };
        const X = c.s + i * 2,
          stain = 0.5 + 0.5 * Math.sin(X * 0.065 + s) * Math.sin(X * 0.0205 + 2 * s);
        const fern = () => (r() < 0.55 ? 5 : 2),
          shrub = () => (r() < 0.45 ? 6 : 4);
        if (urban) {
          if (r() < 0.12) put(0, M + ((s > 0 ? c.right : c.left)[i] === '7' ? 4.05 : 2.1) + r() * 0.8, 0.5);
          continue;
        }
        for (let k = 0; k < 7; k++) put(r() < 0.26 + 0.4 * stain ? 1 : 0, M + 0.05 + r() ** 1.5 * 1.35, 0.55 + 0.35 * stain);
        if (belowWall) continue;
        if (embankment) {
          // the hillside comes down to the verge: tall grass, fern and bramble, no wall
          for (let k = 0; k < 7; k++) put(r() < 0.3 ? 1 : 0, M + 1.3 + r() * 3.4, 1.35);
          if (r() < 0.8) put(fern(), M + 1.8 + r() * 4, 1.2);
          if (r() < 0.55 + 0.35 * stain) put(3, M + 2.2 + r() * 5, 1.15);
          if (r() < 0.6) put(3, M + 6 + r() * 9, 1.3);
          if (r() < 0.24) put(shrub(), M + 3 + r() * 9, 1.05);
          for (let k = 0; k < 3; k++) put(0, M + 4 + r() * 10, 1.7);
        } else if (wall) {
          // the hillside peeks over the wall
          for (let k = 0; k < 3; k++) put(r() < 0.5 ? 0 : 1, M + 2.5 + r() * 2, 1);
          if (r() < 0.55 + 0.4 * stain) put(3, M + 2.7 + r() * 1.6, 1);
          if (r() < 0.45) put(fern(), M + 2.6 + r() * 2.5, 1);
          if (r() < 0.24) put(shrub(), M + 4 + r() * 4, 1);
        } else {
          for (let k = 0; k < 5; k++) put(r() < 0.4 ? 1 : 0, M + 1.4 + r() * 4.5, 1);
          if (r() < 0.32 * stain + 0.08) put(3, M + 2.2 + r() * 4, 0.95);
          if (r() < 0.2) put(fern(), M + 1.8 + r() * 4, 0.9);
          if (r() < 0.05) put(shrub(), M + 4 + r() * 5, 0.9);
        }
        for (let k = 0; k < 7; k++) put(r() < 0.55 ? 0 : 1, M + 4 + r() ** 1.3 * 17, 1.5);
        if (r() < 0.75) put(fern(), M + 4 + r() * 15, 1.25);
        if (r() < 0.45) put(3, M + 5 + r() * 14, 1.1);
        if (r() < 0.16) put(shrub(), M + 6 + r() * 14, 1);
      }
    const p = pts[Math.min(pts.length - 1, i0 + SEGMENT / 2)]!;
    m.forEach((v, f) => {
      if (v.length)
        out.push({ shape: f, matrices: new Float32Array(v), tints: new Float32Array(col[f]!), centre: [p[0], p[1], p[2]], radius: 52 });
    });
  }
  return out;
}

// ---------- what was measured next to the roadway ----------
/** Whether a point falls on the roadway of another street in the chunk. */
function onAsphalt(cs: readonly { c: Roadway; p: P3[] }[]): (x: number, z: number, minusSign: Roadway) => boolean {
  type Seg = { c: Roadway; a: P3; b: P3 };
  const L = 8,
    bucket = new Map<number, Seg[]>(),
    k = (x: number, z: number) => Math.floor(x / L) * 4096 + Math.floor(z / L);
  for (const { c, p } of cs)
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1]!,
        b = p[i]!,
        M = c.width / 2;
      for (let x = Math.floor((Math.min(a[0], b[0]) - M) / L); x <= (Math.max(a[0], b[0]) + M) / L; x++)
        for (let z = Math.floor((Math.min(a[2], b[2]) - M) / L); z <= (Math.max(a[2], b[2]) + M) / L; z++) {
          const q = x * 4096 + z;
          (bucket.get(q) ?? bucket.set(q, []).get(q)!).push({ c, a, b });
        }
    }
  return (x, z, minusSign) =>
    (bucket.get(k(x, z)) ?? []).some(({ c, a, b }) => {
      if (c === minusSign) return false;
      const dx = b[0] - a[0],
        dz = b[2] - a[2],
        q = dx * dx + dz * dz || 1,
        t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / q));
      return Math.hypot(x - a[0] - dx * t, z - a[2] - dz * t) < c.width / 2;
    });
}
/** Would a bush here go through a wall or a railing? */
function beside(edges: readonly Edge[]): (x: number, z: number) => boolean {
  const cells = new Set<number>(),
    k = (x: number, z: number) => Math.round(x / 0.45) * 8192 + Math.round(z / 0.45);
  for (const b of edges)
    b.p.forEach((q, i) => {
      const a = b.p[i - 1];
      if (!a) return;
      const n = Math.ceil(Math.hypot(q[0] - a[0], q[2] - a[2]) / 0.4) || 1;
      for (let j = 0; j <= n; j++)
        for (const u of [-0.25, 0.25])
          for (const w of [-0.25, 0.25]) cells.add(k(a[0] + ((q[0] - a[0]) * j) / n + u, a[2] + ((q[2] - a[2]) * j) / n + w));
    });
  return (x, z) => cells.has(k(x, z));
}
/** Meters of texture at the top of a measured wall: that way the material knows how far the crest is, which is where moss takes hold. */
export const CROWN_GEAR = 95;
const tube = (y: number, g: number, lat = 0): CutProfile => [
  [lat - g, y - g],
  [lat - g, y + g],
  [lat + g, y + g],
  [lat + g, y - g],
  [lat - g, y - g],
];
function post(m: Pile, q: P3, lat: number, d: readonly [number, number], y: number, w: number): void {
  const x = q[0] + d[0] * lat,
    z = q[2] + d[1] * lat,
    b = m.n;
  for (const v of [-0.5, y])
    for (const [a, k] of [
      [-w, -w],
      [w, -w],
      [w, w],
      [-w, w],
    ] as const)
      m.pos.push(x + a, q[1] + v, z + k);
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    m.idx.push(b + k, b + k + 4, b + n, b + n, b + k + 4, b + n + 4);
  }
  m.idx.push(b + 4, b + 7, b + 5, b + 5, b + 7, b + 6);
}
function lineEdge(b: Edge, en: { wall: Pile; removal: Pile; posts: Pile; houses: Houses }): void {
  const { p, h } = b,
    d = rightward(p),
    H = (i: number) => h[i]!;
  // Each cap has its own face: the path wall is stone and is seen from both sides and from above.
  const solidBlock = (g: number) => {
    sweep(
      en.wall,
      p,
      (i) => [
        [-g, -0.6],
        [-g + 0.03, H(i)],
        [g - 0.03, H(i) + 0.03],
        [g, -0.6],
      ],
      1.9,
      0,
      true,
      (i) => CROWN_GEAR - H(i) - 0.6,
    );
    for (const i of [0, p.length - 1]) {
      // the ends, closed
      const q = p[i]!,
        [a, c] = d[i]!,
        n = en.wall.n,
        y = H(i);
      for (const [lat, high] of [
        [-g, -0.6],
        [-g + 0.03, y],
        [g - 0.03, y + 0.03],
        [g, -0.6],
      ] as const) {
        en.wall.pos.push(q[0] + a * lat, q[1] + high, q[2] + c * lat);
        en.wall.uv.push(lat / 1.9, (CROWN_GEAR - y + high) / 1.9);
      }
      en.wall.idx.push(...(i ? [n, n + 1, n + 2, n, n + 2, n + 3] : [n, n + 2, n + 1, n, n + 3, n + 2]));
    }
  };
  if (b.t === 'c') return solidBlock(0.24);
  if (b.t === 'm') return solidBlock(0.15);
  if (b.t === 'q')
    sweep(en.removal, p, (i) => {
      const y = Math.min(0.85, Math.max(0.6, H(i))) - 0.32;
      return [
        [0.02, y],
        [-0.05, y + 0.08],
        [0.04, y + 0.16],
        [-0.05, y + 0.24],
        [0.02, y + 0.32],
      ];
    });
  else
    for (const [f, g] of b.t === 'b'
      ? ([
          [1, 0.03],
          [0.66, 0.018],
          [0.33, 0.018],
        ] as const)
      : ([
          [1, 0.022],
          [0.75, 0.012],
          [0.5, 0.012],
          [0.25, 0.012],
        ] as const))
      sweep(en.removal, p, (i) => tube(H(i) * f - g, g));
  let s = 0,
    last = -9;
  p.forEach((q, i) => {
    if (i) s += Math.hypot(q[0] - p[i - 1]![0], q[2] - p[i - 1]![2]);
    if (s - last < (b.t === 'b' ? 1.9 : 3.8) && i < p.length - 1) return;
    last = s;
    post(
      en.posts,
      q,
      b.t === 'q' ? 0.1 : 0,
      d[i]!,
      b.t === 'q' ? Math.min(0.85, Math.max(0.6, H(i))) - 0.02 : H(i),
      b.t === 'q' ? 0.05 : 0.028,
    );
  });
}

// ---------- doorway numbers ----------
/** Each plate, a 26 by 19 cm rectangle with its cell in the texture. */
export function number_(plates: readonly Plate[]): MeshPart | undefined {
  if (!plates.length) return undefined;
  const m = new Pile();
  for (const { p, n, num } of plates) {
    const b = m.n,
      tx = -n[1],
      tz = n[0],
      c = num % COLUMNS,
      f = Math.floor(num / COLUMNS); // t: to the viewer's right
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ] as const) {
      const d = (0.5 - u) * 0.26;
      m.pos.push(p[0] + tx * d, p[1] + (v - 0.5) * 0.19, p[2] + tz * d);
      m.nor.push(n[0], 0, n[1]);
      m.uv.push((c + u) / COLUMNS, 1 - (f + 1 - v) / ROWS_N);
    }
    m.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return m.mesh();
}

// ---------- chunk ----------
const WITH_LINES = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$/;
/** Also city streets with two lanes on the map: the generator gives those more than 6 m. */
const withLines = (c: Roadway) => WITH_LINES.test(c.kind) || (/^(residential|unclassified)$/.test(c.kind) && c.width > 6);
/** Elevation of what you step on: the sidewalk where there is one, which sits above the terrain, otherwise the terrain. */
export function walkable(
  streets: readonly { p: readonly P3[]; M: number; exists: Record<number, boolean[]> }[],
  height: (x: number, z: number) => number,
): (x: number, z: number) => number {
  const withIt = streets
    .filter((c) => c.exists[1]?.some(Boolean) || c.exists[-1]?.some(Boolean))
    .map((c) => ({
      ...c,
      R: c.M + 2.1,
      x0: Math.min(...c.p.map((q) => q[0])),
      x1: Math.max(...c.p.map((q) => q[0])),
      z0: Math.min(...c.p.map((q) => q[2])),
      z1: Math.max(...c.p.map((q) => q[2])),
    }));
  return (x, z) => {
    let y = height(x, z);
    for (const c of withIt) {
      if (x < c.x0 - c.R || x > c.x1 + c.R || z < c.z0 - c.R || z > c.z1 + c.R) continue;
      for (let i = 0; i < c.p.length - 1; i++) {
        const a = c.p[i]!,
          b = c.p[i + 1]!,
          dx = b[0] - a[0],
          dz = b[2] - a[2],
          q = dx * dx + dz * dz;
        if (q < 1e-6) continue;
        const t = ((x - a[0]) * dx + (z - a[2]) * dz) / q;
        if (t < 0 || t > 1) continue;
        const d = ((x - a[0]) * -dz + (z - a[2]) * dx) / Math.sqrt(q);
        if (Math.abs(d) < c.M || Math.abs(d) > c.R || !c.exists[d > 0 ? 1 : -1]?.[i]) continue;
        y = Math.max(y, a[1] + (b[1] - a[1]) * t + 0.15);
      }
    }
    return y;
  };
}
const TRAIN_LANE: CutProfile = [
  [-0.035, 0.3],
  [-0.03, 0.43],
  [0.03, 0.43],
  [0.035, 0.3],
];
export function buildChunk(rawData: ChunkData): ChunkParts {
  const [x0, z0] = corner(rawData.keyName),
    q = rawData.objects.tracksList
      ? { ...rawData, objects: { ...rawData.objects, tracksList: splice(rawData.objects.tracksList) } }
      : rawData,
    d = { ...q, heights: flatten(q, x0, z0) },
    train = toTrack(q.objects, x0, z0),
    l = reader(d),
    o = d.objects,
    rel = (p: P3[]): P3[] => p.map(([x, y, z]) => [x - x0, y, z - z0]);
  const e = d.centerline,
    dist = (x: number, z: number, m: number) => {
      let a = Infinity;
      for (let i = 0; i < e.length; i += 2) {
        const u = Math.max(0, Math.abs(e[i]! - x0 - x) - m),
          v = Math.max(0, Math.abs(e[i + 1]! - z0 - z) - m),
          q = u * u + v * v;
        if (q < a) a = q;
      }
      return Math.sqrt(a);
    };
  const meshes: ChunkParts['meshes'] = { ground: terrain(d, dist, fitIn(d, x0, z0)) },
    putIn = (k: Part, m: Pile, uv = true) => {
      const x = m.mesh(uv);
      if (x) meshes[k] = x;
    };
  const isNew = () => new Pile(),
    roadway = isNew(),
    footpath = isNew(),
    sidewalk = isNew(),
    shoulder = isNew(),
    wall = isNew(),
    removal = isNew(),
    posts = isNew(),
    streets = isNew(),
    ballast = isNew(),
    rails = isNew(),
    river = isNew(),
    marks = isNew(),
    houses = new Houses(),
    plants: Batch[] = [];
  const edges = (o.edges ?? []).filter((b) => b.p.length > 1 && b.h.length === b.p.length).map((b) => ({ ...b, p: rel(b.p) })),
    cover = beside(edges),
    sidewalks = new Map<Roadway, Record<number, boolean[]>>();
  const onTopOf = onAsphalt((o.roadways ?? []).filter((c) => !c.tunnel && !c.bridge).map((c) => ({ c, p: rel(c.points) })));
  for (const b of edges) lineEdge(b, { wall, removal, posts, houses });
  for (const c of o.roadways ?? []) {
    const p = rel(c.points),
      M = c.width / 2;
    if (c.tunnel) continue;
    // Six meters of texture at every width: painted lines stay in place.
    const joined = !!o.asphalt && !c.bridge && c.swatch !== undefined,
      /** Next to a sidewalk, a square or another street the edge has no grass: there the painted roadway ends at the line and the asphalt carries on. */ short =
        (side: string, i: number) => (joined && '347'.includes(side[i] ?? '0') ? 0.918 : 1); // over the single surface only the painted roadway is laid
    sweep(
      withLines(c) && (c.swatch === undefined || /[12]/.test(c.swatch)) ? roadway : footpath,
      p,
      (i) =>
        joined && (c.swatch![i] === '0' || !withLines(c))
          ? null
          : [
              [-M * short(c.left, i), 0.05 * (1 - short(c.left, i))],
              [0, 0.05],
              [M * short(c.right, i), 0.05 * (1 - short(c.right, i))],
            ],
      2.7 * (c.width / 6),
      c.s + (c.bridge ? NO_VERGE : 0),
      false,
      (i) => M * (1 - short(c.left, i)),
    );
    if (withLines(c))
      sweep(marks, p, (i) =>
        c.swatch?.[i] === '2'
          ? [
              [-0.055, 0.062],
              [0.055, 0.062],
            ]
          : null,
      );
    // Two stretches meeting at an angle leave an open wedge on the outside: a disc of asphalt covers it.
    if (!joined)
      for (const q of [p[0]!, p[p.length - 1]!]) {
        const b = footpath.n,
          R = M - 0.15;
        footpath.pos.push(q[0], q[1] + 0.02, q[2]);
        footpath.uv.push(1.1, 0);
        for (let k = 0; k < 14; k++) {
          const a = (k / 14) * 6.2832;
          footpath.pos.push(q[0] + Math.cos(a) * R, q[1] - 0.02, q[2] + Math.sin(a) * R);
          footpath.uv.push(1.1 + Math.cos(a) * 0.9, Math.sin(a));
          footpath.idx.push(b, b + 1 + ((k + 1) % 14), b + 1 + k);
        }
      }
    const withSidewalk: Record<number, boolean[]> = {};
    sidewalks.set(c, withSidewalk);
    if (c.bridge) {
      // deck with curb, narrow sidewalk and railing
      // The dirt asphalt ends in a curve and does not reach the deck: two more meters underneath cover the notch.
      for (const [q, r] of [
        [p[0]!, p[1]!],
        [p[p.length - 1]!, p[p.length - 2]!],
      ])
        if (q && r) {
          const h = Math.hypot(q[0] - r[0], q[2] - r[2]) || 1,
            u = (q[0] - r[0]) / h,
            w = (q[2] - r[2]) / h;
          sweep(
            footpath,
            [
              [q[0] - u * 0.3, q[1], q[2] - w * 0.3],
              [q[0] + u * 2.2, q[1], q[2] + w * 2.2],
            ],
            () => [
              [-M + 0.1, 0.02],
              [M - 0.1, 0.02],
            ],
            2.7 * (c.width / 6),
            NO_VERGE,
          );
        }
      const exists = (s: number, i: number) => (s > 0 ? c.right : c.left)[i] === '2';
      sweep(
        sidewalk,
        p,
        () => [
          [M, -0.02],
          [M, -0.95],
          [-M, -0.95],
          [-M, -0.02],
        ],
        1,
        c.s,
      );
      sweep(
        sidewalk,
        p,
        (i) =>
          exists(1, i)
            ? [
                [M, -0.05],
                [M, 0.14],
                [M + 1.25, 0.15],
                [M + 1.3, -0.95],
                [M, -0.95],
              ]
            : null,
        1,
        c.s,
      );
      sweep(
        sidewalk,
        p,
        (i) =>
          exists(-1, i)
            ? [
                [-M, -0.95],
                [-M - 1.3, -0.95],
                [-M - 1.25, 0.15],
                [-M, 0.14],
                [-M, -0.05],
              ]
            : null,
        1,
        c.s,
      );
      for (const s of [-1, 1])
        for (const [y, g] of [
          [1.12, 0.035],
          [0.7, 0.018],
          [0.3, 0.018],
        ] as const) {
          const q = s * (M + 1.15),
            k: CutProfile = [
              [q - g, y - g],
              [q - g, y + g],
              [q + g, y + g],
              [q + g, y - g],
              [q - g, y - g],
            ];
          sweep(removal, p, (i) => (exists(s, i) ? k : null), 1, c.s);
        }
    } else
      for (const s of [-1, 1]) {
        // Sidewalk where there are houses on that side, cut at side streets. Elsewhere, verge.
        const dd = rightward(p),
          withIt = p.map((q, i) => {
            const [a, b] = dd[i]!;
            const v = (s > 0 ? c.right : c.left)[i];
            return (
              v === '7' ||
              (v === '3' && ![1.5, 2.6, 4].some((k) => l.ground(q[0] + a * s * (M + k), q[2] + b * s * (M + k)) === GROUND.roadway))
            );
          });
        const plain = withIt.map((_, i) => {
          const v = withIt.slice(Math.max(0, i - 4), i + 5);
          return v.filter(Boolean).length * 2 > v.length;
        });
        withSidewalk[s] = plain;
        const K = 2.15,
          parks = (i: number) => (s > 0 ? c.right : c.left)[i] === '7' && plain[i]!,
          A2: CutProfile =
            s < 0
              ? [
                  [-M - 1.7 - K, -0.3],
                  [-M - 1.7 - K, 0.15],
                  [-M - K, 0.13],
                  [-M - K, -0.05],
                ]
              : [
                  [M + K, -0.05],
                  [M + K, 0.13],
                  [M + 1.7 + K, 0.15],
                  [M + 1.7 + K, -0.3],
                ],
          gap: CutProfile =
            s < 0
              ? [
                  [-M - K - 0.02, 0.015],
                  [-M + 0.05, -0.01],
                ]
              : [
                  [M - 0.05, -0.01],
                  [M + K + 0.02, 0.015],
                ];
        sweep(streets, p, (i) => (parks(i) ? gap : null), 2.7, c.s);
        const A: CutProfile =
            s < 0
              ? [
                  [-M - 1.9, -0.3],
                  [-M - 1.9, 0.15],
                  [-M, 0.13],
                  [-M, -0.05],
                ]
              : [
                  [M, -0.05],
                  [M, 0.13],
                  [M + 1.9, 0.15],
                  [M + 1.9, -0.3],
                ],
          C: CutProfile =
            s < 0
              ? [
                  [-M - 2.2, -0.2],
                  [-M, 0],
                ]
              : [
                  [M, 0],
                  [M + 2.2, -0.2],
                ];
        // Where parking starts or ends, the sidewalk widens out to the curb.
        const jump = (i: number) => plain[i]! && [i - 1, i + 1].some((k) => plain[k] && parks(k) !== parks(i)),
          wideCut: CutProfile =
            s < 0
              ? [
                  [-M - 1.9 - K, -0.3],
                  [-M - 1.9 - K, 0.15],
                  [-M, 0.13],
                  [-M, -0.05],
                ]
              : [
                  [M, -0.05],
                  [M, 0.13],
                  [M + 1.9 + K, 0.15],
                  [M + 1.9 + K, -0.3],
                ];
        // Where it ends, the sidewalk drops to street level over two meters: a ramp, not a step. At the chunk cut the neighbor carries on.
        const endsAt = (i: number) => (i > 0 && !plain[i - 1]) || (i < p.length - 1 && !plain[i + 1]),
          descends = (k: CutProfile) => k.map(([x, y]) => [x, Math.min(y, -0.03)] as const),
          recess = (k: CutProfile) => {
            const b = descends(k);
            return (i: number) => (endsAt(i) ? b : k);
          },
          AR = recess(A),
          A2R = recess(A2),
          wideR = recess(wideCut);
        sweep(sidewalk, p, (i) => (plain[i] && !parks(i) ? AR(i) : null), 1, c.s);
        sweep(sidewalk, p, (i) => (parks(i) ? A2R(i) : null), 1, c.s);
        sweep(sidewalk, p, (i) => (jump(i) ? wideR(i) : null), 1, c.s); // With a sidewalk or paving alongside there is no grass verge, nor at the mouth of a street.
        const pavement = (i: number) => {
          const q = p[i]!,
            [a, b] = dd[i]!;
          for (const k of [1.5, 3.5, 5.5]) {
            const v = l.ground(q[0] + a * s * (M + k), q[2] + b * s * (M + k));
            if (v !== GROUND.roadway) return v === GROUND.built;
          }
          return false;
        };
        sweep(shoulder, p, (i) =>
          (s > 0 ? c.right : c.left)[i] === '4' || pavement(i) || (plain[i] && plain[i + 1] !== false && plain[i - 1] !== false) ? null : C,
        );
      }
    for (const s of [-1, 1]) {
      const what = s > 0 ? c.right : c.left,
        withIt = (v: string, cut: CutProfile) => {
          const k = cut.map(([a, b]) => [a * s, b] as const);
          return (i: number) => (what[i] === v ? k : null);
        };
      sweep(
        wall,
        p,
        withIt('1', [
          [M + 1.5, -0.3],
          [M + 1.65, 1.15],
          [M + 2.15, 1.2],
          [M + 2.3, -0.3],
        ]),
        1.9,
        c.s,
        true,
      );
      const railing = withIt('2', [
        [M + 0.42, 0.45],
        [M + 0.35, 0.53],
        [M + 0.44, 0.61],
        [M + 0.35, 0.69],
        [M + 0.42, 0.77],
      ]);
      if (!c.bridge) sweep(removal, p, (i) => (withSidewalk[s]?.[i] ? null : railing(i)), 1, c.s);
      const dd = rightward(p);
      p.forEach((q, i) => {
        if (what[i] !== '2' || withSidewalk[s]?.[i] || (!c.bridge && Math.round(c.s / 2 + i) % 2)) return;
        const [dx, dz] = dd[i]!,
          side = c.bridge ? 1.15 : 0.5,
          cx = q[0] + dx * s * (M + side),
          cz = q[2] + dz * s * (M + side),
          b = posts.n,
          w = c.bridge ? 0.03 : 0.05;
        for (const y of c.bridge ? [0.1, 1.12] : [-0.3, 0.8])
          for (const [a, k] of [
            [-w, -w],
            [w, -w],
            [w, w],
            [-w, w],
          ] as const) {
            posts.pos.push(cx + a, q[1] + y, cz + k);
          }
        for (let k = 0; k < 4; k++) {
          const n = (k + 1) % 4;
          posts.idx.push(b + k, b + k + 4, b + n, b + n, b + k + 4, b + n + 4);
        }
        posts.idx.push(b + 4, b + 7, b + 5, b + 5, b + 7, b + 6);
      });
    }
    plants.push(...verge(c, p, x0, z0, l, train, cover, (x, z) => onTopOf(x, z, c)));
  }
  // Tall walls: ashlar, with the stones of the old houses and a coping.
  for (const q of o.walls ?? [])
    if (q.p.length > 1 && q.h.length === q.p.length) {
      const p = rel(q.p),
        n = rightward(p),
        high = (i: number) => Math.min(9, Math.max(0.5, q.h[i]!)),
        F = [0, 0, 0, GROUND_FLOOR.blind],
        tint: P3 = [0.185, 0.165, 0.13],
        rim: P3 = [0.25, 0.24, 0.215];
      let u = 0;
      for (let i = 0; i < p.length - 1; i++) {
        const a = p[i]!,
          b = p[i + 1]!,
          l = Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (l < 0.01) continue;
        const [na, nb] = [n[i]!, n[i + 1]!],
          ha = high(i),
          hb = high(i + 1),
          en = (o: P3, m: readonly [number, number], d: number, y: number, uu: number, v: number) =>
            [o[0] + m[0] * d, o[1] + y, o[2] + m[1] * d, uu, v] as const;
        houses.face(
          [en(a, na, 0, -0.5, u, 0), en(a, na, 0.12, ha, u, ha), en(b, nb, 0.12, hb, u + l, hb), en(b, nb, 0, -0.5, u + l, 0)],
          [-na[0], 0, -na[1]],
          tint,
          WALL.stone,
          F,
        );
        houses.face(
          [en(a, na, 0.06, ha, 0, 0), en(a, na, 0.62, ha + 0.05, 0, 1), en(b, nb, 0.62, hb + 0.05, 1, 1), en(b, nb, 0.06, hb, 1, 0)],
          [0, 1, 0],
          rim,
          WALL.plain,
          F,
        );
        u += l;
      }
    }
  /** Deck with parapets and railing. Piers only where there is a gap and they do not stand on a street. */
  const trainBridge = (p: P3[]) => {
    sweep(sidewalk, p, () => [
      [-2.35, 0.55],
      [-2.7, 0.55],
      [-2.7, -1.15],
      [2.7, -1.15],
      [2.7, 0.55],
      [2.35, 0.55],
      [2.3, 0.15],
    ]);
    sweep(sidewalk, p, () => [
      [-2.3, 0.15],
      [-2.35, 0.55],
    ]);
    for (const s of [-1, 1])
      for (const y of [1.0, 1.45])
        sweep(removal, p, () => {
          const q = s * 2.55,
            g = 0.03;
          return [
            [q - g, y - g],
            [q - g, y + g],
            [q + g, y + g],
            [q + g, y - g],
            [q - g, y - g],
          ];
        });
    const street = [...(o.roadways ?? []), ...(o.streets ?? [])].filter((c) => !('tunnel' in c && c.tunnel)),
      dd = rightward(p),
      F = [0, 0, 0, GROUND_FLOOR.blind],
      tint: P3 = [0.27, 0.26, 0.24];
    let s = 0,
      last = -4;
    p.forEach((q, i) => {
      if (i) s += Math.hypot(q[0] - p[i - 1]![0], q[2] - p[i - 1]![2]);
      const tip = i === 0 || i === p.length - 1,
        y0 = l.height(q[0], q[2]) - 1.2,
        y1 = q[1] - 1.1;
      if (y1 - y0 < 2 || (!tip && s - last < 17)) return;
      if (
        l.ground(q[0], q[2]) === GROUND.roadway ||
        street.some((c) => c.points.some((v) => Math.hypot(v[0] - x0 - q[0], v[2] - z0 - q[2]) < c.width / 2 + 2.4))
      )
        return;
      last = s;
      const [ax, az] = dd[i]!,
        bx = -az,
        bz = ax,
        E = (a: number, b: number): [number, number] => [q[0] + ax * a * 1.9 + bx * b * 0.6, q[2] + az * a * 1.9 + bz * b * 0.6],
        v = [E(-1, -1), E(1, -1), E(1, 1), E(-1, 1)];
      v.forEach((A, k) => {
        const B = v[(k + 1) % 4]!,
          L = Math.hypot(B[0] - A[0], B[1] - A[1]),
          mx = (A[0] + B[0]) / 2 - q[0],
          mz = (A[1] + B[1]) / 2 - q[2],
          m = Math.hypot(mx, mz) || 1;
        houses.face(
          [
            [A[0], y0, A[1], 0, 0],
            [A[0], y1, A[1], 0, y1 - y0],
            [B[0], y1, B[1], L, y1 - y0],
            [B[0], y0, B[1], L, 0],
          ],
          [mx / m, 0, mz / m],
          tint,
          WALL.stone,
          F,
        );
      });
    });
  };
  const tips = [...(o.roadways ?? []), ...(o.streets ?? [])]
    .filter((c) => c.bridge && c.points.length > 1)
    .flatMap((c) => {
      const p = rel(c.points),
        n = p.length - 1;
      return [
        [p[0]!, p[1]!],
        [p[n]!, p[n - 1]!],
      ].map(([a, b]) => {
        const l = Math.hypot(b![0] - a![0], b![2] - a![2]) || 1;
        return { x: a![0], z: a![2], dx: (b![0] - a![0]) / l, dz: (b![2] - a![2]) / l, w: c.width / 2 + 1.2 };
      });
    });
  const dashboard = [...(o.roadways ?? []), ...(o.streets ?? [])]
    .filter((c) => c.bridge)
    .flatMap((c) => rel(c.points).map((q) => [q[0], q[2], c.width / 2 + 2] as const));
  if (o.asphalt)
    extend(
      streets,
      o.asphalt,
      x0,
      z0,
      true,
      (x, z, dx, dz) =>
        tips.some(
          (q) =>
            Math.abs((x - q.x) * q.dx + (z - q.z) * q.dz) < 2.5 &&
            Math.abs((z - q.z) * q.dx - (x - q.x) * q.dz) < q.w &&
            Math.abs(dx * q.dx + dz * q.dz) < 0.75,
        ),
      (x, z) => dashboard.some((q) => Math.hypot(q[0] - x, q[1] - z) < q[2]),
    );
  // The curb of roundabouts: a closed loop.
  for (const i of o.islands ?? []) {
    const p = rel(i.points),
      area = p.reduce((s, q, k) => {
        const r = p[(k + 1) % p.length]!;
        return s + q[0] * r[2] - r[0] * q[2];
      }, 0),
      v = area > 0 ? p : [...p].reverse();
    sweep(sidewalk, [...v, v[0]!, v[1]!], () => [
      [-0.06, -0.12],
      [-0.02, 0.15],
      [0.32, 0.17],
      [0.5, -0.1],
    ]);
  }
  for (const q of o.marks ?? [])
    if (q.length === 4) {
      const [a, b, c, e] = rel(q) as [P3, P3, P3, P3],
        k = marks.n,
        spin = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
      for (const v of [a, b, c, e]) marks.pos.push(v[0], v[1] + 0.1, v[2]);
      marks.idx.push(...(spin < 0 ? [k, k + 1, k + 2, k, k + 2, k + 3] : [k, k + 2, k + 1, k, k + 3, k + 2]));
    }
  // White line around the island, a hand's width from the curb.
  if (o.asphalt)
    for (const i of o.islands ?? []) {
      const p = rel(i.points),
        area = p.reduce((s, q, k) => {
          const r = p[(k + 1) % p.length]!;
          return s + q[0] * r[2] - r[0] * q[2];
        }, 0),
        v = area > 0 ? p : [...p].reverse();
      sweep(marks, [...v, v[0]!, v[1]!], () => [
        [-0.5, 0.012],
        [-0.38, 0.012],
      ]);
    }
  for (const c of o.streets ?? [])
    if (!c.joined)
      sweep(
        streets,
        rel(c.points),
        () =>
          c.bridge
            ? [
                [-c.width / 2 - 0.5, 0],
                [c.width / 2 + 0.5, 0],
              ]
            : [
                [-c.width / 2 - 0.6, -0.35],
                [-c.width / 2, 0],
                [c.width / 2, 0],
                [c.width / 2 + 0.6, -0.35],
              ],
        2.7 * (c.width / 6),
      );
  for (const c of o.streets ?? [])
    if (c.bridge) {
      const p = rel(c.points),
        M = c.width / 2 + 0.5;
      sweep(sidewalk, p, () => [
        [M, -1],
        [-M, -1],
      ]);
      // Where the deck meets another street there is no edge face or railing: they would cut across the roadway.
      for (const s of [-1, 1]) {
        const v = s > 0 ? c.right : c.left,
          only = (k: CutProfile) => (i: number) => (v && v[i] !== '2' ? null : k);
        sweep(
          sidewalk,
          p,
          only(
            s > 0
              ? [
                  [M, 0.22],
                  [M, -1],
                ]
              : [
                  [-M, -1],
                  [-M, 0.22],
                ],
          ),
        );
        for (const y of [0.55, 1.05]) {
          const q = s * (M - 0.06),
            g = 0.03;
          sweep(
            removal,
            p,
            only([
              [q - g, y - g],
              [q - g, y + g],
              [q + g, y + g],
              [q + g, y - g],
              [q - g, y - g],
            ]),
          );
        }
      }
    }
  for (const v of o.tracksList ?? []) {
    const p = rel(v.points),
      dv = rightward(p);
    // Where a wall holds up the track, the ballast ends at it: otherwise its slope goes through the wall and comes out on the roadway.
    const skirt = (i: number, s: number) => {
      const q = p[i]!,
        [a, c] = dv[i]!;
      let m = 3.6;
      for (const b of edges)
        if (b.t === 'c' || b.t === 'm')
          for (const o of b.p) {
            const x = o[0] - q[0],
              z = o[2] - q[2],
              lat = (x * a + z * c) * s;
            if (lat > 1 && lat < m && Math.abs(x * c - z * a) < 3) m = lat;
          }
      return m < 3.6 ? Math.max(1.65, m - 0.2) : m;
    };
    sweep(
      ballast,
      p,
      v.bridge
        ? () => [
            [-2.3, 0.22],
            [-1.6, 0.3],
            [1.6, 0.3],
            [2.3, 0.22],
          ]
        : (i) => [
            [-skirt(i, -1), -1.5],
            [-1.6, 0.3],
            [1.6, 0.3],
            [skirt(i, 1), -1.5],
          ],
    );
    if (v.bridge) trainBridge(p);
    for (const r of [-0.5, 0.5]) sweep(rails, p, () => TRAIN_LANE.map(([a, b]) => [a + r, b] as const));
  }
  for (const b of o.mouths ?? []) trainMouth(houses, rel([b.p])[0]!, b.d, b.width);
  let flow: number[] = [],
    shore: number[][] = [];
  if (o.water) {
    const own = o.water.v.map((q, i) => (i % 3 === 0 ? q - x0 : i % 3 === 2 ? q - z0 : q));
    shore = shoreline(own, o.water.i);
    const sheet = refine(own, o.water.i, shore);
    extend(river, sheet, 0, 0, false);
    flow = sheetFlow(sheet.v, shore, { heights: rawData.heights, base: o.base });
    moveAside(ballast, o.water, x0, z0);
  }
  if (o.rivers) {
    const narrow = ribbons(
        o.rivers.map((r) => ({ p: rel(r.points), ...(r.kind === 'river' ? { half: 6, lift: 0.15 } : { half: 1, lift: 0 }) })),
        l.surface,
        shore,
      ),
      b = river.n;
    river.pos.push(...narrow.pos);
    river.idx.push(...narrow.idx.map((k) => k + b));
    flow.push(...narrow.flow);
  }
  const water = [
      ...(o.rivers ?? []).filter((r) => r.kind === 'river').flatMap((r) => r.points),
      ...(o.water
        ? Array.from({ length: Math.floor(o.water.v.length / 9) }, (_, i): P3 => [
            o.water!.v[i * 9]!,
            o.water!.v[i * 9 + 1]!,
            o.water!.v[i * 9 + 2]!,
          ])
        : []),
    ],
    toRiver = (x: number, z: number) => {
      let a = Infinity;
      for (const q of water) a = Math.min(a, (q[0] - x0 - x) ** 2 + (q[2] - z0 - z) ** 2);
      return Math.sqrt(a);
    };
  const forest = trees(d, x0, z0, l, dist, toRiver, train),
    thinOnes = (o.roadways ?? []).filter((c) => c.detailed).map((c) => ({ c, p: rel(c.points), sidewalk: sidewalks.get(c) }));
  if (thinOnes.length) {
    const axles = thinOnes.flatMap(({ c, p }) => p.filter((_, i) => c.detailed![i] === '1')),
      near: [number, number][] = [];
    for (let i = 0; i < forest.length; i += TREE) {
      const x = forest[i]!,
        y = forest[i + 1]!,
        z = forest[i + 2]!,
        m = axles.reduce((q, v) => Math.min(q, Math.hypot(v[0] - x, v[2] - z)), Infinity);
      if (m < 30) near.push([x, z]);
      if (m < 16 && l.ground(x, z) === GROUND.built) thing(houses, { t: 'treePit', p: [x + x0, y, z + z0], r: 0 }, x0, z0, 0);
    }
    const patches = pave(thinOnes, near, (x, z, salVal) => rngAt(x + x0, z + z0, salVal));
    if (patches) meshes.patches = patches;
  }
  const floors = new Map<number, number>();
  for (const c of o.buildings ?? []) floors.set(c.house, Math.max(c.n, floors.get(c.house) ?? 1));
  const treads = walkable(
    [...sidewalks].map(([c, exists]) => ({ p: rel(c.points), M: c.width / 2, exists })),
    l.height,
  );
  for (const c of o.buildings ?? [])
    if (c.footprint.length > 2)
      house(houses, c, floors.get(c.house)!, x0, z0, treads, Math.min(...c.footprint.map(([x, z]) => dist(x - x0, z - z0, 0))));
  for (const q of o.things ?? [])
    thing(
      houses,
      q,
      x0,
      z0,
      Math.min(
        dist(q.p[0] - x0, q.p[2] - z0, 0),
        ...(q.b ? [dist(q.b[0] - x0, q.b[2] - z0, 0), dist((q.p[0] + q.b[0]) / 2 - x0, (q.p[2] + q.b[2]) / 2 - z0, 0)] : []),
      ),
    );
  putIn('roadway', roadway);
  putIn('footpath', footpath);
  putIn('sidewalk', sidewalk);
  putIn('shoulder', shoulder);
  putIn('wall', wall);
  putIn('guardrail', removal);
  putIn('posts', posts, false);
  putIn('streets', streets);
  putIn('marks', marks, false);
  putIn('ballast', ballast);
  putIn('rails', rails, false);
  putIn('river', river, false);
  if (meshes.river) meshes.river.flow = new Float32Array(flow);
  const ed = houses.mesh();
  if (ed) meshes.buildings = ed;
  const numbering = number_(houses.plates);
  if (numbering) meshes.numbers = numbering;
  let roof = -Infinity,
    ground = Infinity;
  for (const v of d.heights) {
    if (v > roof) roof = v;
    if (v < ground) ground = v;
  }
  return { keyName: d.keyName, meshes, trees: forest, verge: plants, roof: roof / 100 + o.base, ground: ground / 100 + o.base };
}
/** Buffers transferred to the main thread without copying them. */
export const transferables = (p: ChunkParts): ArrayBuffer[] =>
  [
    ...Object.values(p.meshes).flatMap((m) => [m.pos, m.nor, m.idx, m.uv, m.house, m.facadeData, m.flow]),
    p.trees,
    ...p.verge.flatMap((l) => [l.matrices, l.tints]),
  ]
    .filter((a) => !!a)
    .map((a) => a!.buffer as ArrayBuffer);
