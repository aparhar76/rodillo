import { CatmullRomCurve3, Vector3 } from 'three';
import { color, Part, v } from './parts';

/** Section of a tube: center, half width (sideways), half depth and how boxy it is (2, an ellipse; 5, almost a rectangle). */
export type Station = [c: Vector3, width: number, depth: number, boxy?: number];
export type LoftOptions = {
  faces?: number;
  /** Rings between one section and the next. */ steps?: number;
  /** Cut-off tail, as in aero tubes: +1 or -1 says which side of the depth is flat. */ tail?: number;
  /** Rounded ends, of this length. Without it, flat. */ dome?: number;
  /** Open ends: those buried in another part. */ open?: boolean;
  /** Color along the tube, instead of a single one. */ tint?: (t: number, spin: number) => number;
};
/** Profile of a turned part, from left to right over the outside: position on the axle and radius. */
export type Profile = readonly (readonly [x: number, r: number])[];

const TURN = Math.PI * 2,
  A = v(0, 0, 0),
  B = v(0, 0, 0);
const catmull = (a: number, b: number, c: number, d: number, u: number) =>
  0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u);

/** Finer shapes than `Part`, with vertices shared between faces. `fine` below 1 thins out everything at once. */
export class Shaper extends Part {
  constructor(readonly fine = 1) {
    super();
  }
  /** How many columns a turned part of so many laps ends up with. */
  columns(laps: number): number {
    return this.many(laps, 6);
  }
  protected many(n: number, least: number): number {
    return Math.max(least, Math.round(n * this.fine));
  }
  /** Skin over a grid of points, `columns` per row. `closed` joins the last column to the first. `tint` null leaves a hole. */
  skin(grid: Vector3[], columns: number, tint: number | ((row: number, column: number) => number | null), closed = true): this {
    const rows = grid.length / columns,
      vertices = new Map<number, Int32Array>(),
      at = (i: number, j: number) => grid[i * columns + (closed ? (j + columns) % columns : Math.max(0, Math.min(columns - 1, j)))]!;
    const vertex = (i: number, j: number, h: number) => {
      let made = vertices.get(h);
      if (!made) vertices.set(h, (made = new Int32Array(rows * columns).fill(-1)));
      const k = i * columns + (closed ? j % columns : j);
      if (made[k]! < 0) {
        const p = grid[k]!,
          c = color(h);
        A.subVectors(at(i, j + 1), at(i, j - 1)).cross(B.subVectors(at(Math.min(rows - 1, i + 1), j), at(Math.max(0, i - 1), j)));
        if (A.lengthSq() < 1e-24) A.subVectors(p, at(i ? 0 : rows - 1, j)); // the tip of a dome
        A.normalize();
        made[k] = this.pos.length / 3;
        this.pos.push(p.x, p.y, p.z);
        this.nor.push(A.x, A.y, A.z);
        this.col.push(c.r, c.g, c.b);
      }
      return made[k]!;
    };
    for (let i = 0; i < rows - 1; i++)
      for (let j = 0; j < (closed ? columns : columns - 1); j++) {
        const h = typeof tint === 'number' ? tint : tint(i, j);
        if (h === null) continue;
        const a = vertex(i, j, h),
          b = vertex(i, j + 1, h),
          c = vertex(i + 1, j + 1, h),
          d = vertex(i + 1, j, h);
        this.idx.push(a, b, c, a, c, d);
      }
    return this;
  }
  /** Tube whose section changes along the way. */
  loft(sections: readonly Station[], h: number, o: LoftOptions = {}): this {
    const curve = new CatmullRomCurve3(
        sections.map((q) => q[0]),
        false,
        'centripetal',
      ),
      faces = this.many(o.faces ?? 12, 3),
      last = sections.length - 1,
      N = last * this.many(o.steps ?? 4, 1),
      grid: Vector3[] = [];
    let side = Math.abs(curve.getTangent(0).x) > 0.95 ? v(0, 0, 1) : v(1, 0, 0);
    const start = curve.getTangent(0),
      end = curve.getTangent(1);
    const ring = (t: number, scale: number, shift: number) => {
      const T = t <= 0 ? start : t >= 1 ? end : curve.getTangent(t),
        c = curve.getPoint(t).addScaledVector(T, shift),
        k = Math.min(last - 1, Math.floor(t * last)),
        u = t * last - k,
        of = (n: 1 | 2) =>
          Math.max(
            1e-4,
            catmull(sections[Math.max(0, k - 1)]![n], sections[k]![n], sections[k + 1]![n], sections[Math.min(last, k + 2)]![n], u),
          ) * scale,
        boxy = (sections[k]![3] ?? 2) * (1 - u) + (sections[k + 1]![3] ?? 2) * u,
        w = of(1),
        d = of(2);
      side = side.clone().addScaledVector(T, -side.dot(T)).normalize();
      const up = T.clone().cross(side);
      for (let j = 0; j < faces; j++) {
        const g = ((j + 0.5) / faces) * TURN,
          x = Math.cos(g),
          y = Math.sin(g),
          e = 2 / (o.tail && y * o.tail > 0 ? boxy + 3 : boxy);
        grid.push(
          c
            .clone()
            .addScaledVector(side, Math.sign(x) * Math.abs(x) ** e * w)
            .addScaledVector(up, Math.sign(y) * Math.abs(y) ** e * d * (o.tail && y * o.tail > 0 ? 0.72 : 1)),
        );
      }
    };
    const dome = o.dome ?? 0;
    if (dome) for (const a of [0.03, 0.7]) ring(0, Math.sin((a * Math.PI) / 2), -dome * Math.cos((a * Math.PI) / 2));
    const before = grid.length / faces;
    for (let i = 0; i <= N; i++) ring(i / N, 1, 0);
    if (dome) for (const a of [0.7, 0.03]) ring(1, Math.sin((a * Math.PI) / 2), dome * Math.cos((a * Math.PI) / 2));
    const tint = o.tint;
    this.skin(grid, faces, tint ? (i, j) => tint(Math.max(0, Math.min(1, (i - before + 0.5) / N)), ((j + 1) / faces) * TURN) : h);
    if (!dome && !o.open)
      for (const [row, T, s] of [
        [0, start, -1],
        [N, end, 1],
      ] as const) {
        const c = color(tint ? tint(s > 0 ? 1 : 0, 0) : h),
          b = this.pos.length / 3;
        for (let j = 0; j < faces; j++) {
          const p = grid[row * faces + j]!;
          this.pos.push(p.x, p.y, p.z);
          this.nor.push(T.x * s, T.y * s, T.z * s);
          this.col.push(c.r, c.g, c.b);
        }
        for (let j = 1; j < faces - 1; j++) this.idx.push(b, ...(s > 0 ? [b + j, b + j + 1] : [b + j + 1, b + j]));
      }
    return this;
  }
  /** Round wire or tube through several points. */
  wire(points: readonly Vector3[], r: number, h: number, faces = 6, steps = 3): this {
    return this.loft(
      points.map((p): Station => [p, r, r]),
      h,
      { faces, steps },
    );
  }
  /** Turned part around an axle that runs along x. `teeth`: how many, and how tall, on the points of the profile marked in `toothed`. */
  lathe(
    c: Vector3,
    profile: Profile,
    h: number | ((row: number, column: number) => number | null),
    laps: number,
    teeth?: { n: number; tall: number; toothed: readonly number[] },
  ): this {
    const n = teeth ? teeth.n * 2 : this.many(laps, 6),
      grid: Vector3[] = [];
    profile.forEach(([x, r], i) => {
      for (let k = 0; k < n; k++) {
        const a = (k / n) * TURN,
          R = r - (teeth && k % 2 && teeth.toothed.includes(i) ? teeth.tall : 0);
        grid.push(v(c.x + x, c.y + Math.cos(a) * R, c.z + Math.sin(a) * R));
      }
    });
    return this.skin(grid, n, h);
  }
  /** Flat washer with its rim: `x` is the middle, `thick` the whole thickness. With `teeth`, a sprocket. `left` false or `right` false saves a hidden face. */
  washer(
    c: Vector3,
    thick: number,
    inner: number,
    outer: number,
    h: number,
    laps: number,
    o: { teeth?: number; tall?: number; left?: boolean; right?: boolean; rim?: number; bore?: boolean } = {},
  ): this {
    const x = thick / 2,
      count = o.teeth ? this.many(o.teeth, 9) : 0,
      jag = (...toothed: number[]) => (count ? { n: count, tall: o.tall ?? 0.004, toothed } : undefined);
    if (o.left !== false)
      this.lathe(
        c,
        [
          [-x, inner],
          [-x, outer],
        ],
        h,
        laps,
        jag(1),
      );
    this.lathe(
      c,
      [
        [-x, outer],
        [x, outer],
      ],
      o.rim ?? h,
      laps,
      jag(0, 1),
    );
    if (o.right !== false)
      this.lathe(
        c,
        [
          [x, outer],
          [x, inner],
        ],
        h,
        laps,
        jag(0),
      );
    if (o.bore)
      this.lathe(
        c,
        [
          [x, inner],
          [-x, inner],
        ],
        h,
        laps,
        jag(),
      );
    return this;
  }
}

/** A pulley or sprocket the chain goes around, seen from the right with the front to the right: 1, clockwise; -1, the other way. */
export type Pulley = { c: Vector3; r: number; way: 1 | -1 };
/** Closed run of a chain around its sprockets, in the order it visits them, cut every `pitch` meters or a little less. */
export function chainRun(pulleys: readonly Pulley[], pitch: number): Vector3[] {
  const flat = pulleys.map((p) => ({ a: -p.c.z, b: p.c.y, x: p.c.x, r: p.r, s: p.way })),
    spans = flat.map((p, i) => {
      const q = flat[(i + 1) % flat.length]!,
        n = Math.atan2(q.b - p.b, q.a - p.a) + Math.acos((p.s * p.r - q.s * q.r) / Math.hypot(q.a - p.a, q.b - p.b));
      return {
        n,
        from: [p.a + p.s * p.r * Math.cos(n), p.b + p.s * p.r * Math.sin(n)],
        to: [q.a + q.s * q.r * Math.cos(n), q.b + q.s * q.r * Math.sin(n)],
      };
    }),
    path: Vector3[] = [];
  flat.forEach((p, i) => {
    // First around the sprocket, from where the chain arrives to where it leaves; then the straight stretch.
    const arrives = spans[(i + flat.length - 1) % flat.length]!,
      leaves = spans[i]!,
      q = flat[(i + 1) % flat.length]!,
      base = p.s > 0 ? 0 : Math.PI;
    let turn = (leaves.n - arrives.n) * -p.s;
    turn = ((turn % TURN) + TURN) % TURN;
    const laps = Math.max(1, Math.ceil(turn / 0.12));
    for (let k = 0; k < laps; k++) {
      const a = arrives.n + base - p.s * turn * (k / laps);
      path.push(v(p.x, p.b + p.r * Math.sin(a), -(p.a + p.r * Math.cos(a))));
    }
    path.push(v(p.x, leaves.from[1]!, -leaves.from[0]!), v(q.x, leaves.to[1]!, -leaves.to[0]!));
  });
  path.push(path[0]!.clone());
  const far = [0];
  for (let i = 1; i < path.length; i++) far.push(far[i - 1]! + path[i]!.distanceTo(path[i - 1]!));
  const n = Math.ceil(far.at(-1)! / pitch / 2) * 2,
    out: Vector3[] = [];
  for (let k = 0, i = 1; k < n; k++) {
    const d = (k / n) * far.at(-1)!;
    while (far[i]! < d) i++;
    out.push(path[i - 1]!.clone().lerp(path[i]!, (d - far[i - 1]!) / Math.max(1e-9, far[i]! - far[i - 1]!)));
  }
  return out;
}
