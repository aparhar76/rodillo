/** Goes through all the chunks of whatever real routes are in public/routes/. Without them it's skipped. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { earthRoutes, folder } from './realRoutes';
import { openIndex, openChunk, takeOut } from '../src/route/container';
import { TREE, buildChunk, splice, corner, flatten, reader, type SceneObjects, type ChunkParts } from '../src/world/build';
import { house, Houses } from '../src/world/houses';
import { Traffic } from '../src/world/traffic';
import { FIELDS, mountRoute, type Meta, type Route } from '../src/route/route';

// The longest routes take over half a minute on a busy Mac: what is checked here is the scenery, not the speed.
vi.setConfig({ testTimeout: 120_000 });

const routes = earthRoutes;
describe.skipIf(!routes.length).each(routes.length ? routes : ['none'])('real route %s', (fileName) => {
  let r: Route;
  const t = new Map<string, { o: SceneObjects; p: ChunkParts; l: ReturnType<typeof reader>; heights: Uint16Array }>();
  beforeAll(async () => {
    const f = new Blob([readFileSync(new URL(fileName, folder))]),
      c = await openIndex(f),
      extracts = async (k: string) => (await takeOut(f, c, k)).buffer as ArrayBuffer;
    r = mountRoute(
      JSON.parse(new TextDecoder().decode(await extracts('route.json'))) as Meta,
      new Float32Array(await extracts('centerline.f32')),
      null,
    );
    const e: number[] = [];
    for (let i = 0; i < r.centerline.length; i += FIELDS * 5) e.push(r.centerline[i]!, r.centerline[i + 2]!);
    for (const k of r.chunks) {
      const [x, z] = corner(k),
        near: number[] = [];
      for (let i = 0; i < e.length; i += 2)
        if (e[i]! > x - 1600 && e[i]! < x + 2100 && e[i + 1]! > z - 1600 && e[i + 1]! < z + 2100) near.push(e[i]!, e[i + 1]!);
      const q = await openChunk(await extracts(`t/${k}`)),
        o = JSON.parse(new TextDecoder().decode(q['objects.json']!)) as SceneObjects,
        heights = new Uint16Array(q['heights.u16']!.buffer as ArrayBuffer),
        d = { keyName: k, heights, landCover: q['landCover.u8']!, canopy: q['canopy.u8'], objects: o, centerline: new Float32Array(near) };
      t.set(k, { o, p: buildChunk(d), l: reader(d), heights });
    }
  }, 60_000);
  afterAll(() => t.clear()); // a dozen routes at once do not fit in memory

  test('nobody on the road is removed in plain sight', () => {
    for (const kmh of [22, 30]) {
      let seed = kmh;
      const t = new Traffic(r, 'normal', () => (seed = (seed * 16807) % 2147483647) / 2147483647),
        badSamples: string[] = [];
      let before = new Map<number, number>(),
        seenOnes = 0;
      const passing = new Set<number>(); // a bike that has passed you disappears at 190 m
      for (let m = 50; m < r.extent - 400; m += (kmh / 3.6) * 0.05) {
        const v = t.move(m, kmh, 0.05),
          a = new Map(v.map((q) => [q.id, q.s - m]));
        for (const q of v) if (q.kind === 'bike' && q.dir > 0) passing.add(q.id);
        for (const [k, d] of before)
          if (!a.has(k)) {
            seenOnes++;
            if (d > -49 && d < (passing.has(k) ? 188 : 299)) badSamples.push(`${m | 0} a ${d | 0} m`);
          }
        before = a;
      }
      expect(seenOnes).toBeGreaterThan(5);
      expect(badSamples).toEqual([]);
    }
  });
  test('the roadway sits on the terrain', () => {
    const badSamples: string[] = [];
    for (const [k, { o, l }] of t) {
      const [x, z] = corner(k);
      for (const c of o.roadways ?? [])
        if (!c.bridge && !c.tunnel)
          for (const q of c.points) {
            const h = q[1] - l.height(q[0] - x, q[2] - z),
              stuck = () =>
                (o.roadways ?? []).some(
                  (v) =>
                    v !== c &&
                    v.points.some(
                      (w, i) =>
                        Math.hypot(w[0] - q[0], w[2] - q[2]) < (v.width + c.width) / 2 + 4.5 &&
                        w[1] < q[1] - 1 &&
                        (v.right[i] === '4' ||
                          v.left[i] === '4' ||
                          (o.walls ?? []).some((h) => h.p.some((e) => Math.hypot(e[0] - q[0], e[2] - q[2]) < c.width / 2 + 2))),
                    ),
                ); // two lanes at two heights: a wall holds up the upper one, or the asphalt joins them as a ramp
            if (h < -0.02 || (h > 1.25 && !(h < 1.8 && stuck())))
              // next to another, lower one the terrain gives way: up to 1 m, hidden by the verge
              badSamples.push(`${k} ${c.id} ${c.kind} ${h.toFixed(2)} en ${q[0].toFixed(0)},${q[2].toFixed(0)}`);
          }
    }
    expect(badSamples.slice(0, 12), `${badSamples.length} points`).toEqual([]);
  });
  test('no tree stands on the roadway', () => {
    let badly = 0;
    for (const [k, { o, p }] of t) {
      const [x, z] = corner(k),
        cs = (o.roadways ?? []).filter((c) => !c.tunnel);
      if (!cs.length) continue;
      for (let i = 0; i < p.trees.length; i += TREE)
        for (const c of cs)
          if (c.points.some((q) => Math.hypot(q[0] - x - p.trees[i]!, q[2] - z - p.trees[i + 2]!) < c.width / 2 + 2)) badly++;
    }
    expect(badly).toBe(0);
  });
  test('the journey always has a chunk underneath and never jumps', () => {
    let worst = 0;
    for (let i = 0; i < r.centerline.length; i += FIELDS) {
      expect(t.has(`${Math.floor(r.centerline[i]! / 500)}_${Math.floor(r.centerline[i + 2]! / 500)}`)).toBe(true);
      if (i) worst = Math.max(worst, (Math.abs(r.centerline[i + 1]! - r.centerline[i - FIELDS + 1]!) / r.step) * 100);
    }
    expect(worst).toBeLessThan(18); // a short ramp on an access or a track goes over 16 %; the trainer gets no more than that
  });
  test('the asphalt neither rises above the wheel nor sinks below it', () => {
    const badSamples: string[] = [],
      tri = new Map<string, number[][]>();
    if (![...t.values()].some((v) => v.o.asphalt)) return;
    for (const { o } of t.values()) {
      const q = o.asphalt;
      if (q)
        for (let i = 0; i < q.i.length; i += 3) {
          const T = [0, 1, 2].flatMap((k) => q.v.slice(q.i[i + k]! * 3, q.i[i + k]! * 3 + 3)),
            X = [T[0]!, T[3]!, T[6]!],
            Z = [T[2]!, T[5]!, T[8]!];
          for (let x = Math.floor(Math.min(...X) / 10); x <= Math.max(...X) / 10; x++)
            for (let z = Math.floor(Math.min(...Z) / 10); z <= Math.max(...Z) / 10; z++) {
              const k = `${x},${z}`;
              (tri.get(k) ?? tri.set(k, []).get(k)!).push(T);
            }
        }
    }
    // On a bridge or in a tunnel, the surface asphalt belongs to another street: it's enough that it doesn't cut it.
    const separately = [...t.values()].flatMap((v) => (v.o.roadways ?? []).filter((c) => c.bridge || c.tunnel).flatMap((c) => c.points)),
      other = (x: number, z: number) => separately.some((q) => Math.abs(q[0] - x) < 4 && Math.abs(q[2] - z) < 4);
    for (let i = 0; i < r.centerline.length; i += FIELDS) {
      const x = r.centerline[i]!,
        y = r.centerline[i + 1]!,
        z = r.centerline[i + 2]!;
      for (const T of tri.get(`${Math.floor(x / 10)},${Math.floor(z / 10)}`) ?? []) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = T as [number, number, number, number, number, number, number, number, number],
          d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz),
          u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d,
          v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const h = u * ay + v * by + (1 - u - v) * cy - y;
        if ((h > 0.1 && !(h > 4 && other(x, z))) || (h < -0.3 && !other(x, z)))
          badSamples.push(`m ${((i / FIELDS) * r.step).toFixed(0)}: ${h.toFixed(2)}`);
        break;
      }
    }
    expect(badSamples).toEqual([]);
  });
  test('no wall, railing or pole crosses the lane being ridden', () => {
    const bucket = new Map<string, number[]>();
    for (let i = 0; i < r.centerline.length; i += FIELDS) {
      const q = `${Math.floor(r.centerline[i]! / 5)},${Math.floor(r.centerline[i + 2]! / 5)}`;
      (bucket.get(q) ?? bucket.set(q, []).get(q)!).push(i);
    }
    const badSamples = new Set<string>();
    for (const [k, { p }] of t)
      for (const part of ['guardrail', 'posts', 'wall'] as const) {
        const g = p.meshes[part];
        if (!g) continue;
        const [x0, z0] = corner(k),
          v = (n: number) => [g.pos[n * 3]! + x0, g.pos[n * 3 + 1]!, g.pos[n * 3 + 2]! + z0] as const;
        for (let i = 0; i < g.idx.length; i += 3)
          for (const [a, b] of [
            [0, 1],
            [1, 2],
            [2, 0],
          ] as const)
            for (const u of [0, 0.25, 0.5, 0.75]) {
              const A = v(g.idx[i + a]!),
                B = v(g.idx[i + b]!),
                x = A[0] + (B[0] - A[0]) * u,
                y = A[1] + (B[1] - A[1]) * u,
                z = A[2] + (B[2] - A[2]) * u,
                c = Math.floor(x / 5),
                f = Math.floor(z / 5);
              for (let q = -1; q < 2; q++)
                for (let w = -1; w < 2; w++)
                  for (const j of bucket.get(`${c + q},${f + w}`) ?? []) {
                    const d = Math.hypot(r.centerline[j]! - x, r.centerline[j + 2]! - z),
                      h = y - r.centerline[j + 1]!;
                    if (d < 2.2 && h > 0.2 && h < 2.5) badSamples.add(`${part} ${k} m ${Math.round((j / FIELDS) * r.step)}`);
                  }
            }
      }
    expect([...badSamples].slice(0, 12), `${badSamples.size} points`).toEqual([]);
  });
  test('no railway structure blocks the way: neither tunnel mouths nor piers on the lane', () => {
    const badSamples = new Set<string>();
    for (const { o } of t.values())
      for (const b of o.mouths ?? [])
        for (let i = 0; i < r.centerline.length; i += FIELDS * 2) {
          const dx = r.centerline[i]! - b.p[0],
            dz = r.centerline[i + 2]! - b.p[2],
            f = dx * b.d[0] + dz * b.d[1],
            a = dx * -b.d[1] + dz * b.d[0];
          if (f > -2 && f < 12 && Math.abs(a) < b.width / 2 + 4) badSamples.add(`boca en el m ${((i / FIELDS) * r.step).toFixed(0)}`);
        }
    for (const [k, { o, p }] of t) {
      const g = p.meshes.buildings;
      if (!g || !o.tracksList?.some((v) => v.bridge)) continue;
      const [x, z] = corner(k),
        bucket = new Set<string>();
      for (let i = 0; i < r.centerline.length; i += FIELDS)
        bucket.add(`${Math.round(r.centerline[i]!)},${Math.round(r.centerline[i + 2]!)}`);
      for (let i = 0; i < g.idx.length; i += 3) {
        const [A, B] = [g.idx[i]! * 3, g.idx[i + 1]! * 3];
        for (const u of [0, 0.5, 1])
          if (
            bucket.has(
              `${Math.round(x + g.pos[A]! + (g.pos[B]! - g.pos[A]!) * u)},${Math.round(z + g.pos[A + 2]! + (g.pos[B + 2]! - g.pos[A + 2]!) * u)}`,
            )
          )
            badSamples.add(`obra en ${k}`);
      }
    }
    expect([...badSamples]).toEqual([]);
  });
  test('no road sign, street lamp or stop inside a house', () => {
    const badOnes = new Set<string>(),
      inside = (pl: [number, number][], x: number, z: number) => {
        let s = false;
        for (let i = 0, j = pl.length - 1; i < pl.length; j = i++) {
          const [a, b] = pl[i]!,
            [c, d] = pl[j]!;
          if (b > z !== d > z && x < ((c - a) * (z - b)) / (d - b) + a) s = !s;
        }
        return s;
      };
    const ed = [...t.values()].flatMap((v) => v.o.buildings ?? []);
    for (const [k, { o }] of t)
      for (const c of o.things ?? [])
        if (['signal', 'streetLamp', 'halt', 'trafficLight'].includes(c.t))
          for (const e of ed)
            if (
              Math.abs(e.footprint[0]![0] - c.p[0]) < 90 &&
              Math.abs(e.footprint[0]![1] - c.p[2]) < 90 &&
              inside(e.footprint, c.p[0], c.p[2])
            )
              badOnes.add(`${c.t} en ${k} ${c.p[0].toFixed(0)},${c.p[2].toFixed(0)}`);
    expect([...badOnes].slice(0, 10), `${badOnes.size}`).toEqual([]);
  });
  test('no house in the middle of the roadway', () => {
    const badOnes = new Set<string>();
    const inside = (pl: [number, number][], x: number, z: number) => {
      let s = false;
      for (let i = 0, j = pl.length - 1; i < pl.length; j = i++) {
        const [a, b] = pl[i]!,
          [c, d] = pl[j]!;
        if (b > z !== d > z && x < ((c - a) * (z - b)) / (d - b) + a) s = !s;
      }
      return s;
    };
    const ed = [...t.values()].flatMap((v) => v.o.buildings ?? []);
    for (let i = 0; i < r.centerline.length; i += FIELDS * 2)
      for (const e of ed)
        if (
          Math.abs(e.footprint[0]![0] - r.centerline[i]!) < 80 &&
          Math.abs(e.footprint[0]![1] - r.centerline[i + 2]!) < 80 &&
          inside(e.footprint, r.centerline[i]!, r.centerline[i + 2]!)
        )
          badOnes.add(`${e.id} en el m ${((i / FIELDS) * r.step).toFixed(0)}`);
    expect([...badOnes]).toEqual([]);
  });
  test('no house rises higher than its floor count says', () => {
    const badOnes: string[] = [];
    for (const [k, { o, l }] of t) {
      const [x, z] = corner(k);
      for (const e of o.buildings ?? []) {
        let far = Infinity;
        for (let i = 0; i < r.centerline.length; i += FIELDS * 10)
          far = Math.min(far, Math.hypot(r.centerline[i]! - e.footprint[0]![0], r.centerline[i + 2]! - e.footprint[0]![1]));
        if (far > 500) continue;
        /* beyond that you can't see whether it rests on its high side */ const m = new Houses();
        house(m, e, e.n, x, z, l.height, 0);
        const g = m.mesh();
        if (!g) continue;
        let high = -1e9;
        for (let i = 1; i < g.pos.length; i += 3) high = Math.max(high, g.pos[i]!);
        const ground = Math.min(...e.footprint.map(([a, b]) => l.height(a - x, b - z)));
        if (
          high - e.elevation > e.n * 3.4 + 9 ||
          e.elevation - ground > 17 /* each wall lowers its door up to four floors; a 75 m industrial building on a hillside reaches 16 */
        )
          badOnes.push(
            `${e.id} ${e.usage} n${e.n} rises ${(high - e.elevation).toFixed(0)} elevation ${(e.elevation - ground).toFixed(0)}`,
          );
      }
    }
    expect(badOnes).toEqual([]);
  });
  test('no roof extends beyond its footprint by more than the eaves', () => {
    const badOnes: string[] = [];
    for (const [k, { o, l }] of t) {
      const [x, z] = corner(k);
      for (const e of o.buildings ?? []) {
        let far = Infinity;
        for (let i = 0; i < r.centerline.length; i += FIELDS * 10)
          far = Math.min(far, Math.hypot(r.centerline[i]! - e.footprint[0]![0], r.centerline[i + 2]! - e.footprint[0]![1]));
        if (far > 500) continue;
        const m = new Houses();
        house(m, e, e.n, x, z, l.height, 1000);
        const g = m.mesh();
        if (!g) continue;
        let a = 0,
          p = 0;
        for (let i = 0; i < g.idx.length; i += 3) {
          if (g.house![g.idx[i]! * 4 + 3]! < 10) continue;
          const [A, B, C] = [0, 1, 2].map((j) => g.idx[i + j]! * 3) as [number, number, number];
          a +=
            Math.abs(
              (g.pos[B]! - g.pos[A]!) * (g.pos[C + 2]! - g.pos[A + 2]!) - (g.pos[C]! - g.pos[A]!) * (g.pos[B + 2]! - g.pos[A + 2]!),
            ) / 2;
        }
        e.footprint.forEach((q, i) => {
          const r = e.footprint[(i + 1) % e.footprint.length]!;
          p += (q[0] * r[1] - r[0] * q[1]) / 2;
        });
        if (Math.abs(a - Math.abs(p)) > 1) badOnes.push(`${e.id} tejado ${a.toFixed(0)} footprint ${Math.abs(p).toFixed(0)}`);
      }
    }
    expect(badOnes).toEqual([]);
  });
  test('the railway is clear: no plants or terrain above the ballast', () => {
    let trees = 0,
      bushes = 0,
      peeks = 0,
      n = 0;
    for (const [k, { o, p, heights }] of t) {
      if (!o.tracksList?.length) continue;
      const [x, z] = corner(k),
        tracksList = splice(o.tracksList),
        v: [number, number, number][] = [];
      for (const { points, bridge } of tracksList)
        if (!bridge)
          points.forEach((q, i) => {
            const a = points[i - 1];
            if (a)
              for (let u = 0; u < 1; u += 0.25)
                v.push([a[0] + (q[0] - a[0]) * u - x, a[1] + (q[1] - a[1]) * u, a[2] + (q[2] - a[2]) * u - z]);
          });
      const near = (a: number, b: number, m: number) => v.some((q) => Math.hypot(q[0] - a, q[2] - b) < m);
      for (let i = 0; i < p.trees.length; i += TREE) if (near(p.trees[i]!, p.trees[i + 2]!, 4.8)) trees++;
      for (const c of p.verge)
        for (let i = 0; i < c.matrices.length; i += 16) if (near(c.matrices[i + 12]!, c.matrices[i + 14]!, 3.8)) bushes++;
      const l = reader({
        heights: flatten({ heights, objects: { ...o, tracksList } }, x, z),
        landCover: new Uint8Array(40_000),
        objects: o,
      });
      const streets = [...(o.roadways ?? []), ...(o.streets ?? [])].flatMap((c) =>
        c.points.map((q) => [q[0] - x, q[2] - z, c.width / 2 + 13] as const),
      ); // next to a street, the street rules
      for (const q of v)
        if (q[0] > 0 && q[0] < 500 && q[2] > 0 && q[2] < 500) {
          n++;
          if (l.height(q[0], q[2]) > q[1] + 0.25 && !streets.some(([a, b, m]) => Math.hypot(a - q[0], b - q[2]) < m)) peeks++;
        }
    }
    expect(trees).toBe(0);
    expect(bushes).toBe(0);
    expect(peeks / Math.max(1, n)).toBeLessThan(0.01);
  });
  test('all meshes are numbers', () => {
    for (const { p } of t.values())
      for (const m of Object.values(p.meshes)) expect(m.pos.every(Number.isFinite) && m.nor.every(Number.isFinite)).toBe(true);
  });
});
