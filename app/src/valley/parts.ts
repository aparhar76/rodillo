import { BufferAttribute, BufferGeometry, CatmullRomCurve3, Color, Vector3 } from 'three';

/** Shapes for what is modeled in code, life size and facing -z. Colors go in the vertices: a single material. */
export const C = {
  jersey: 0x8c9f35,
  dark: 0x4d5a1c,
  cream: 0xe9e4d2,
  bibShorts: 0x15181a,
  skin: 0xb07a58,
  sock: 0xeceae2,
  shoeItem: 0xdcdad3,
  sole: 0x1b1d1f,
  hull: 0xe6e5de,
  gap: 0x1c1f20,
  glove: 0x1d2022,
  onFrame: 0x27404a,
  carbon: 0x17191b,
  metal: 0x9aa0a3,
  rubber: 0x101112,
  light: 0xc2261c,
  waterBottle: 0xdfe3df,
  // Only on the bike: each one has its own shine in `shine.ts`.
  tyre: 0x141516,
  rim: 0x1a1c1e,
  decal: 0x5c6164,
  steel: 0x777a7e,
  chain: 0x696a6c,
  pin: 0x474849,
  spoke: 0x3a3d3f,
  alloy: 0x4a4e51,
  tape: 0x151617,
  bottleCap: 0x2a2d2f,
  screen: 0x4c5a55,
  digit: 0xc9d2cc,
  shell: 0x18191b,
  // Only on the rider.
  hair: 0x2b1d14,
  lens: 0x14181d,
  lip: 0x9a5f4a,
};
export const v = (x: number, y: number, z: number) => new Vector3(x, y, z),
  color = (h: number) => new Color(h);
/** Section: center, half width, half depth and forward offset of the curve. */
export type RingShape = [p: Vector3, width: number, background: number];

export class Part {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  /** Smooth sleeve over several sections. `tint` gives the color of each segment, with a clean cut between segments. */
  sleeveMesh(
    a: readonly RingShape[],
    tint: (t: number, spin: number) => number,
    faces = 18,
    steps = 5,
    cover = true,
    bumps: (t: number, spin: number) => number = () => 1,
  ): this {
    const centerline = new CatmullRomCurve3(
        a.map((q) => q[0]),
        false,
        'centripetal',
      ),
      N = (a.length - 1) * steps,
      f: { c: Vector3; x: Vector3; y: Vector3; w: number; d: number }[] = [];
    let side = Math.abs(centerline.getTangent(0).x) > 0.95 ? v(0, 0, 1) : v(1, 0, 0); // a single tube from side to side came to nothing
    for (let i = 0; i <= N; i++) {
      const t = i / N,
        k = Math.min(a.length - 2, Math.floor(t * (a.length - 1))),
        u = t * (a.length - 1) - k,
        s = u * u * (3 - 2 * u),
        T = centerline.getTangent(t);
      side = side.clone().addScaledVector(T, -side.dot(T)).normalize();
      f.push({
        c: centerline.getPoint(t),
        x: side,
        y: T.clone().cross(side).normalize(),
        w: a[k]![1] + (a[k + 1]![1] - a[k]![1]) * s,
        d: a[k]![2] + (a[k + 1]![2] - a[k]![2]) * s,
      });
    }
    const point = (i: number, j: number) => {
      const q = f[i]!,
        g = (j / faces) * Math.PI * 2,
        r = bumps(i / N, g);
      return q.c
        .clone()
        .addScaledVector(q.x, Math.cos(g) * q.w * r)
        .addScaledVector(q.y, Math.sin(g) * q.d * r);
    };
    const normal = (i: number, j: number) => {
      const a1 = point(Math.min(N, i + 1), j).sub(point(Math.max(0, i - 1), j)),
        b1 = point(i, j + 1).sub(point(i, j - 1));
      return b1.cross(a1).normalize();
    };
    for (let i = 0; i < N; i++)
      for (let j = 0; j < faces; j++) {
        const c = color(tint((i + 0.5) / N, ((j + 0.5) / faces) * Math.PI * 2)),
          b = this.pos.length / 3;
        for (const [p, q] of [
          [i, j],
          [i, j + 1],
          [i + 1, j + 1],
          [i + 1, j],
        ] as const) {
          this.pos.push(...point(p, q).toArray());
          this.nor.push(...normal(p, q).toArray());
          this.col.push(c.r, c.g, c.b);
        }
        this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      }
    if (cover)
      for (const i of [0, N]) {
        const s = i ? 1 : -1,
          n = centerline.getTangent(i / N).multiplyScalar(s),
          c = color(tint(i ? 1 : 0, 0)),
          b = this.pos.length / 3;
        for (let j = -1; j < faces; j++) {
          const p = j < 0 ? f[i]!.c : point(i, j);
          this.pos.push(...p.toArray());
          this.nor.push(...n.toArray());
          this.col.push(c.r, c.g, c.b);
        }
        for (let j = 0; j < faces; j++) {
          const p = b + 1 + j,
            q = b + 1 + ((j + 1) % faces);
          this.idx.push(...(s > 0 ? [b, p, q] : [b, q, p]));
        }
      }
    return this;
  }
  tube(a: Vector3, b: Vector3, r: number, c: number, r2 = r, faces = 8): this {
    return this.sleeveMesh(
      [
        [a, r, r],
        [b, r2, r2],
      ],
      () => c,
      faces,
      1,
    );
  }
  curve(p: Vector3[], r: number, c: number, faces = 8): this {
    return this.sleeveMesh(
      p.map((q): RingShape => [q, r, r]),
      () => c,
      faces,
      4,
    );
  }
  geo(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setIndex(this.idx);
    return g;
  }
}
/** Closed ring around the x axis. */
export function hoop(p: Part, R: number, width: number, high: number, c: number, laps = 40, faces = 8): void {
  const col = color(c),
    b = p.pos.length / 3;
  for (let i = 0; i <= laps; i++)
    for (let j = 0; j < faces; j++) {
      const a = (i / laps) * Math.PI * 2,
        g = (j / faces) * Math.PI * 2,
        r = R + Math.cos(g) * high,
        n = v(Math.sin(g) / width, (Math.cos(g) * Math.cos(a)) / high, (Math.cos(g) * Math.sin(a)) / high).normalize();
      p.pos.push(Math.sin(g) * width, Math.cos(a) * r, Math.sin(a) * r);
      p.nor.push(...n.toArray());
      p.col.push(col.r, col.g, col.b);
    }
  for (let i = 0; i < laps; i++)
    for (let j = 0; j < faces; j++) {
      const q = (j + 1) % faces,
        A = b + i * faces;
      p.idx.push(A + j, A + faces + j, A + q, A + q, A + faces + j, A + faces + q);
    }
}
