import { MARGIN, NODES, SIDE, STEP } from './build';

/** What the water needs to know at each vertex and no route file says: where it runs, how fast, and how far the shore is.
 *  It comes from the riverbed, which the generator carves under the sheet: the terrain grid reaches 25 m into the neighbouring
 *  chunks, so looking no further than that, both sides of a seam work out the very same numbers. */
type Bed = { heights: Uint16Array; base: number };
type P3 = [number, number, number];

/** The margin of the grid, in meters. A plain number: `build.ts` imports this file and has not set its own constants yet. */
const REACH = 25,
  /** What the generator carves under the sheet (`carve_riverbed`). */ DEEP = 0.7,
  /** How far off, in meters, the distance to the shore may be halfway along a side. */ ERROR = 2.5,
  /** The gravel of `moveAside` covers this much of the sheet: the waterline you see is there and not at the edge of the map. */ GRAVEL = 5.8;
/** m/s for a slope: steep reaches run, flat ones are pools. */
export const speed = (slope: number): number => Math.min(1.9, 14 * Math.sqrt(slope));
const gentle = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Slope of the water around a point and distance to the nearest dry node, both within 25 m.
 *  The carved bed copies the sheet `DEEP` meters lower, so the plane has to go through the point itself. A natural hollow is deeper
 *  than the carving, and the foot of a bank higher, and either would pass for a slope, even upstream: what strays from the plane
 *  counts less and less, lap after lap. If little of the bed ends up agreeing, there is no slope to speak of. */
export function riverbed({ heights, base }: Bed, x: number, y: number, z: number): { slope: [number, number]; dry: number } {
  const u = Math.round(x / STEP) + MARGIN,
    v = Math.round(z / STEP) + MARGIN,
    R = MARGIN + 1,
    seen: [number, number, number, number][] = [];
  for (let f = Math.max(0, v - R); f <= Math.min(NODES - 1, v + R); f++)
    for (let c = Math.max(0, u - R); c <= Math.min(NODES - 1, u + R); c++) {
      const dx = (c - MARGIN) * STEP - x,
        dz = (f - MARGIN) * STEP - z,
        r = (dx * dx + dz * dz) / (REACH * REACH);
      if (r < 1) seen.push([dx, dz, base + heights[f * NODES + c]! / 100 - y + DEEP, (1 - r) ** 2]);
    }
  let gx = 0,
    gz = 0,
    agree = 0;
  for (const spread of [0.3, 0.15, 0.08, 0.05, 0.03, 0.03]) {
    let a = 20,
      b = 0,
      d = 20,
      p = 0,
      q = 0,
      all = 0,
      some = 0;
    for (const [dx, dz, e, weight] of seen) {
      if (e > DEEP - 0.3) continue;
      const w = weight / (1 + ((e - gx * dx - gz * dz) / spread) ** 2);
      all += weight;
      some += w;
      a += w * dx * dx;
      b += w * dx * dz;
      d += w * dz * dz;
      p += w * dx * e;
      q += w * dz * e;
    }
    const D = a * d - b * b;
    gx = (p * d - q * b) / D;
    gz = (q * a - p * b) / D;
    agree = gentle(0.35, 0.65, some / (all || 1));
  }
  let dry = REACH;
  for (const [dx, dz, e] of seen) if (e - gx * dx - gz * dz > DEEP - 0.4) dry = Math.min(dry, Math.hypot(dx, dz));
  return { slope: [gx * agree, gz * agree], dry };
}

/** Meters to the nearest shore, up to 25. */
function toShore(shore: readonly number[][], x: number, z: number): number {
  let near = REACH * REACH;
  for (const [ax, az, bx, bz] of shore) {
    const dx = bx! - ax!,
      dz = bz! - az!,
      f = Math.max(0, Math.min(1, ((x - ax!) * dx + (z - az!) * dz) / (dx * dx + dz * dz || 1))),
      q = (ax! + dx * f - x) ** 2 + (az! + dz * f - z) ** 2;
    if (q < near) near = q;
  }
  return Math.sqrt(near);
}

/** The sheet comes with points on its shore only: its long triangles are cut in half until the middle of the river has points too,
 *  and only where the distance to the shore needs them. Both triangles that share a side are cut, so no crack opens, and only when it
 *  is the longest of both: cutting another one of a flat triangle gives back one just like it, forever. A side on a seam is 4 m at most and is never cut, so the neighbour does not have to know. */
export function refine(v: readonly number[], i: readonly number[], shore: readonly number[][]): { v: number[]; i: number[] } {
  const p = [...v],
    t = [...i],
    beside = new Map<string, number[]>(),
    /** Sides to cut by length, in half meters. */ byLength: [number, number][][] = [],
    name = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`),
    far = new Map<number, number>(),
    away = (k: number) => {
      let d = far.get(k);
      if (d === undefined) far.set(k, (d = toShore(shore, p[k * 3]!, p[k * 3 + 2]!)));
      return d;
    },
    /** The length being gone through, from the top down. */ at = { q: Infinity },
    size = (a: number, b: number) => Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 2]! - p[b * 3 + 2]!),
    note = (a: number, b: number, k: number) => {
      const c = name(a, b),
        l = beside.get(c);
      if (l) l.push(k);
      else {
        beside.set(c, [k]);
        const m = size(a, b);
        if (m <= 2 * ERROR) return;
        const middle = toShore(shore, (p[a * 3]! + p[b * 3]!) / 2, (p[a * 3 + 2]! + p[b * 3 + 2]!) / 2);
        if (Math.abs(middle - (away(a) + away(b)) / 2) > ERROR) (byLength[Math.min(at.q, Math.floor(m * 2))] ??= []).push([a, b]);
      }
    };
  for (let k = 0; k < t.length; k += 3) for (let j = 0; j < 3; j++) note(t[k + j]!, t[k + ((j + 1) % 3)]!, k);
  const sides = (k: number) => [0, 1, 2].map((n) => [t[k + n]!, t[k + ((n + 1) % 3)]!] as const),
    cut = (a: number, b: number): void => {
      const l = size(a, b);
      for (let again = true; again; ) {
        again = false;
        for (const k of beside.get(name(a, b)) ?? []) {
          const long = sides(k).reduce((x, y) => (size(...y) > size(...x) ? y : x));
          if (size(...long) <= l + 1e-6) continue;
          cut(...long);
          again = true;
          break;
        }
      }
      const m = p.length / 3;
      for (let c = 0; c < 3; c++) p.push((p[a * 3 + c]! + p[b * 3 + c]!) / 2);
      for (const k of beside.get(name(a, b))!) {
        const j = [0, 1, 2].find((n) => name(t[k + n]!, t[k + ((n + 1) % 3)]!) === name(a, b))!,
          from = t[k + j]!,
          to = t[k + ((j + 1) % 3)]!,
          tip = t[k + ((j + 2) % 3)]!,
          fresh = t.length,
          l = beside.get(name(to, tip))!;
        t.splice(k, 3, from, m, tip);
        t.push(m, to, tip);
        l[l.indexOf(k)] = fresh;
        note(from, m, k);
        note(m, tip, k);
        note(m, tip, fresh);
        note(m, to, fresh);
      }
      beside.delete(name(a, b));
    };
  for (at.q = byLength.length - 1; at.q >= 0; at.q--)
    for (const [a, b] of byLength[at.q] ?? []) if (beside.has(name(a, b))) cut(a, b);
  return { v: p, i: t };
}

/** Sides that belong to a single triangle: the shore, plus the straight cuts where the next chunk carries on. */
export function shoreline(v: readonly number[], t: readonly number[]): number[][] {
  const sides = new Map<string, [number, number]>();
  for (let k = 0; k < t.length; k += 3)
    for (let j = 0; j < 3; j++) {
      const a = t[k + j]!,
        b = t[k + ((j + 1) % 3)]!,
        c = a < b ? `${a},${b}` : `${b},${a}`;
      if (!sides.delete(c)) sides.set(c, [a, b]);
    }
  const onCut = (a: number, b: number) => (Math.abs(a) < 0.05 && Math.abs(b) < 0.05) || (Math.abs(a - SIDE) < 0.05 && Math.abs(b - SIDE) < 0.05);
  return [...sides.values()]
    .map(([a, b]) => [v[a * 3]!, v[a * 3 + 2]!, v[b * 3]!, v[b * 3 + 2]!])
    .filter(([ax, az, bx, bz]) => !onCut(ax!, bx!) && !onCut(az!, bz!));
}

/** Direction of the banks around a point, with no sense. Angles are averaged doubled: the two shores of a river run opposite ways round the sheet. */
export function along(shore: readonly number[][], x: number, z: number): [number, number] {
  let c = 0,
    s = 0;
  for (const [ax, az, bx, bz] of shore) {
    const dx = bx! - ax!,
      dz = bz! - az!,
      l = Math.hypot(dx, dz);
    if (l < 0.01) continue;
    const w = 1 / (((ax! + bx!) / 2 - x) ** 2 + ((az! + bz!) / 2 - z) ** 2 + 60) ** 2 / l;
    c += w * (dx * dx - dz * dz);
    s += w * 2 * dx * dz;
  }
  const a = Math.atan2(s, c) / 2;
  return [Math.cos(a), Math.sin(a)];
}

/** Slope along `u` of the points of the sheet itself within 45 m. */
function fall(v: readonly number[], x: number, z: number, ux: number, uz: number): number {
  let W = 0,
    t = 0,
    y = 0,
    tt = 0,
    ty = 0;
  for (let k = 0; k < v.length; k += 3) {
    const dx = v[k]! - x,
      dz = v[k + 2]! - z,
      r = (dx * dx + dz * dz) / 2025;
    if (r >= 1) continue;
    const w = (1 - r) ** 2,
      a = dx * ux + dz * uz,
      b = v[k + 1]!;
    W += w;
    t += w * a;
    y += w * b;
    tt += w * a * a;
    ty += w * a * b;
  }
  const d = tt - (t * t) / (W || 1);
  return d > 25 * W ? (ty - (t * y) / W) / d : 0;
}

/** For each vertex of the sheet, in chunk coordinates: speed towards x and z in m/s, and meters to the visible waterline (up to 20). */
export function sheetFlow(v: readonly number[], shore: readonly number[][], bed: Bed): number[] {
  const n = v.length / 3,
    out = new Array<number>(n * 3).fill(0),
    running: [number, number, number, number][] = [],
    still: number[] = [];
  for (let k = 0; k < n; k++) {
    const [x, y, z] = [v[k * 3]!, v[k * 3 + 1]!, v[k * 3 + 2]!],
      { slope, dry } = riverbed(bed, x, y, z),
      cut = Math.max(0, Math.min(x, z, SIDE - x, SIDE - z)),
      // The banks steer the water and the sheet itself says which way is down. At a seam only the bed is the same for both sides.
      [ux, uz] = along(shore, x, z),
      down = fall(v, x, z, ux, uz),
      steer = gentle(0, REACH, cut),
      gx = slope[0] + (ux * down - slope[0]) * steer,
      gz = slope[1] + (uz * down - slope[1]) * steer,
      s = Math.hypot(gx, gz),
      m = speed(s) * gentle(0.4, 1.2, y); // at sea level it does not run anywhere
    if (m > 0) {
      out[k * 3] = (-gx / s) * m;
      out[k * 3 + 1] = (-gz / s) * m;
      if (m > 0.6 && cut > REACH) running.push([x, z, -gx / s, -gz / s]);
    }
    if (m <= 0.6 && y > 0.4) still.push(k);
    // The exact distance knows nothing of the shore across the seam, and the grid does: next to a seam, the grid rules.
    const w = gentle(0, 20, cut);
    out[k * 3 + 2] = Math.min(REACH, dry) * (1 - w) + toShore(shore, x, z) * w - GRAVEL;
  }
  // A pool has no slope to tell where it goes: it drifts slowly along its banks, in the sense of the running water around it, except at the seam, which cannot know.
  const step = Math.ceil(running.length / 400);
  for (const k of still) {
    const [x, z] = [v[k * 3]!, v[k * 3 + 2]!],
      cut = Math.max(0, Math.min(x, z, SIDE - x, SIDE - z));
    let a = 0,
      b = 0;
    for (let j = 0; j < running.length; j += step) {
      const [rx, rz, dx, dz] = running[j]!,
        w = 1 / ((rx - x) ** 2 + (rz - z) ** 2 + 100) ** 2;
      a += w * dx;
      b += w * dz;
    }
    const [ux, uz] = along(shore, x, z),
      h = Math.sign(a * ux + b * uz);
    if (!h) continue;
    const m = 0.45 * gentle(0, 25, cut) * (1 - gentle(0.25, 0.6, Math.hypot(out[k * 3]!, out[k * 3 + 1]!)));
    out[k * 3]! += ux * h * m;
    out[k * 3 + 1]! += uz * h * m;
  }
  return out;
}

/** A narrow river of the map: its line in chunk coordinates, half its width, and how much the water rises over the line. */
export type Ribbon = { p: P3[]; half: number; lift: number };
/** Added to the shore distance of a ribbon so the material knows it has to break its edge and paint the mud: a river or a stream. */
export const RIBBON = 100,
  STREAM = 200;
/** Meters of mud on each side: wider than what is painted, because the noise bites into it. */
const MUD = 1.9,
  ROW = 4.5,
  /** The most it rises over the line of the map. */ HUMP = 0.8;

const onSeam = ([x, , z]: P3) => Math.min(Math.abs(x), Math.abs(z), Math.abs(x - SIDE), Math.abs(z - SIDE)) < 0.05;
function toLine(p: readonly P3[], x: number, z: number): number {
  let near = Infinity;
  for (let i = 0; i < p.length; i++) {
    const a = p[Math.max(0, i - 1)]!,
      b = p[i]!,
      dx = b[0] - a[0],
      dz = b[2] - a[2],
      f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)));
    near = Math.min(near, (a[0] + dx * f - x) ** 2 + (a[2] + dz * f - z) ** 2);
  }
  return Math.sqrt(near);
}
/** A line without its first meters. */
function shorten(p: readonly P3[], meters: number): P3[] {
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1]!,
      b = p[i]!,
      l = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (l > meters) {
      const f = meters / l;
      return [[a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f], ...p.slice(i)];
    }
    meters -= l;
  }
  return [p[p.length - 1]!];
}

/** Narrow rivers and streams, laid over the ground instead of floating on it: flat where there is water, and climbing the bank with
 *  its margin of mud. The shore is measured from the lines themselves, so bends do not fold and two that meet are one water.
 *  Where one ends in the middle of nowhere (a culvert, a road) it closes in a round. */
export function ribbons(
  list: readonly Ribbon[],
  ground: (x: number, z: number) => number,
  /** Of the sheets, where a ribbon is born or dies with no end of its own. */ shore: readonly number[][] = [],
): { pos: number[]; flow: number[]; idx: number[] } {
  const pos: number[] = [],
    flow: number[] = [],
    idx: number[] = [],
    all = list.filter(({ p }) => p.length > 1),
    water = all.map((r) => {
      const isFree = (q: P3) =>
          !onSeam(q) && toShore(shore, q[0], q[2]) > 12 && !all.some((o) => o !== r && toLine(o.p, q[0], q[2]) < o.half + 2),
        length = r.p.reduce((l, q, i) => (i ? l + Math.hypot(q[0] - r.p[i - 1]![0], q[2] - r.p[i - 1]![2]) : 0), 0),
        cut = Math.min(r.half + MUD, length * 0.45);
      let p = [...r.p];
      if (isFree(p[0]!)) p = shorten(p, cut);
      if (isFree(r.p[r.p.length - 1]!)) p = shorten(p.reverse(), cut).reverse();
      const xs = p.map((q) => q[0]),
        zs = p.map((q) => q[2]);
      return { p, half: r.half, box: [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)] as const };
    });
  for (const { p, half, lift } of all) {
    const small = half < 3,
      across = (small ? [0, 0.9, half + MUD * 0.55] : [0, 2.6, 4.6, 6, half + MUD]).flatMap((a) => (a ? [-a, a] : [0])).sort((a, b) => a - b),
      rows: P3[] = [];
    p.forEach((b, i) => {
      const a = p[i - 1];
      if (!a) return rows.push(b);
      const n = Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / ROW);
      for (let k = 1; k <= n; k++) rows.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, a[2] + ((b[2] - a[2]) * k) / n]);
      return 0;
    });
    rows.forEach((q, i) => {
      const a = rows[Math.max(0, i - 2)]!,
        b = rows[Math.min(rows.length - 1, i + 2)]!,
        dx = b[0] - a[0],
        dz = b[2] - a[2],
        h = Math.hypot(dx, dz) || 1,
        m = Math.max(0.5, speed(Math.max(0, a[1] - b[1]) / h)),
        at = (lat: number) => [q[0] - (dz / h) * lat, q[2] + (dx / h) * lat] as const,
        // The line of the map and the ground measured by laser do not quite agree: the water looks for the low ground across the channel,
        // and rises over a hump rather than breaking off.
        low = Math.min(...across.filter((lat) => Math.abs(lat) < half * 0.8).map((lat) => ground(...at(lat)))),
        level = Math.max(q[1] + lift, Math.min(low + 0.1, q[1] + HUMP)),
        /** Negative where the ground still covers it: that stretch is dry, and has no mud either. */ wet = (0.12 - (low - level)) * 7,
        base = pos.length / 3;
      for (const lat of across) {
        const [x, z] = at(lat),
          g = ground(x, z);
        let edge = -9;
        for (const o of water)
          if (x > o.box[0] - 9 && x < o.box[1] + 9 && z > o.box[2] - 9 && z < o.box[3] + 9) edge = Math.max(edge, o.half - toLine(o.p, x, z));
        // Where the ground rises above the water there is no water, however wide the ribbon is.
        edge = Math.max(-9, Math.min(edge, (0.12 - (g - level)) * 7) + Math.min(0, wet) * 3);
        pos.push(x, Math.max(level, g + 0.07), z);
        flow.push((dx / h) * m, (dz / h) * m, edge + (small ? STREAM : RIBBON));
      }
      if (i)
        for (let k = 0; k < across.length - 1; k++) {
          const c = base - across.length + k;
          if ([c, c + 1, base + k, base + k + 1].every((n) => flow[n * 3 + 2]! < (small ? STREAM - 2 : RIBBON - 4))) continue; // never seen
          idx.push(c, c + 1, base + k, c + 1, base + k + 1, base + k);
        }
    });
  }
  return { pos, flow, idx };
}
