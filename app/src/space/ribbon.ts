import { bankAt, pointAt, widthAt, type Route } from '../route/route';

type V3 = [number, number, number];
/** The roadway at a meter: its center, and which way right, up and forward are, with the banking. */
export type Frame = { p: V3; right: V3; up: V3; ahead: V3; half: number };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  unit = (a: V3): V3 => {
    const l = Math.hypot(...a) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };

/** `s` can go past the lap at either end: the lap closes on itself. */
export function frameAt(r: Route, s: number): Frame {
  const lap = r.world!.lap,
    laps = Math.round(r.extent / lap),
    // With several laps the first meters are read from the second: there the heading also knows what comes before.
    m = (((s % lap) + lap) % lap) + (laps > 1 ? lap * (((s % lap) + lap) % lap < lap / 2 ? 1 : 0) : 0),
    c = pointAt(r, m),
    b = bankAt(r, m),
    ahead = unit([Math.sin(c.heading), c.slope / 100, -Math.cos(c.heading)]),
    flat = unit([Math.cos(c.heading), -b, Math.sin(c.heading)]),
    up = unit(cross(flat, ahead));
  return { p: [c.x, c.y, c.z], right: cross(ahead, up), up, ahead, half: widthAt(r, m) / 2 };
}
export const along = (f: Frame, x: number, y: number): V3 => [
  f.p[0] + f.right[0] * x + f.up[0] * y,
  f.p[1] + f.right[1] * x + f.up[1] * y,
  f.p[2] + f.right[2] * x + f.up[2] * y,
];

export type Strip = { pos: Float32Array; nor: Float32Array; tan: Float32Array; road: Float32Array; idx: Uint32Array; at: V3 };
/** Sweeps a profile along the road. Each point of the profile: meters from the center and above it, and its normal in the same plane.
 *  `road` keeps, for the shader, meters along the lap, the first coordinate and the position in the profile, from 0 to 1. */
export function sweep(
  r: Route,
  from: number,
  until: number,
  step: number,
  profile: (half: number) => readonly (readonly [x: number, y: number, nx: number, ny: number])[],
): Strip {
  const n = Math.max(1, Math.round((until - from) / step)),
    k = profile(5).length,
    v = (n + 1) * k,
    at = frameAt(r, (from + until) / 2).p,
    o: Strip = {
      pos: new Float32Array(v * 3),
      nor: new Float32Array(v * 3),
      tan: new Float32Array(v * 3),
      road: new Float32Array(v * 3),
      idx: new Uint32Array(n * (k - 1) * 6),
      at,
    };
  let q = 0;
  for (let i = 0; i <= n; i++) {
    const s = from + ((until - from) * i) / n,
      f = frameAt(r, s);
    profile(f.half).forEach(([x, y, nx, ny], j) => {
      const a = (i * k + j) * 3,
        p = along(f, x, y);
      for (let c = 0; c < 3; c++) {
        o.pos[a + c] = p[c]! - at[c]!;
        o.nor[a + c] = f.right[c]! * nx + f.up[c]! * ny;
        o.tan[a + c] = f.ahead[c]!;
      }
      o.road.set([s, x, j / (k - 1)], a);
      if (i < n && j < k - 1) {
        const b = i * k + j;
        o.idx.set([b, b + 1, b + k, b + 1, b + k + 1, b + k], q);
        q += 6;
      }
    });
  }
  return o;
}
/** How many stars a stretch of fence has on each side, evenly spread. */
export const starCount = (q: { start: number; until: number }): number => Math.round((q.until - q.start) / 1.9);
/** Counts the stars of the fence along the road, for whatever reflects them: star `i` stands at `i + 0.5`. The second number is 0 where there is no such fence. */
export function fenceAt(rails: readonly { start: number; until: number; kind: string }[], s: number): [count: number, there: number] {
  const away = (q: { start: number; until: number }) => Math.max(q.start - s, s - q.until, 0),
    near = rails.filter((q) => q.kind === 'stars').sort((a, b) => away(a) - away(b))[0];
  return near ? [((s - near.start) / (near.until - near.start)) * starCount(near), away(near) ? 0 : 1] : [0, 0];
}
/** Stretches of at most `size` meters that cover a range, to draw only what is in view. */
export function pieces(from: number, until: number, size: number): [number, number][] {
  const n = Math.max(1, Math.ceil((until - from) / size - 1e-6));
  return Array.from({ length: n }, (_, i) => [from + ((until - from) * i) / n, from + ((until - from) * (i + 1)) / n]);
}
