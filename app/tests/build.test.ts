import { describe, expect, it, test } from 'vitest';
import {
  TREE,
  sweep,
  CROWN_GEAR,
  Pile,
  SIDE,
  GROUND,
  buildChunk,
  splice,
  transferables,
  fitIn,
  reader,
  NODES,
  type Edge,
  type ChunkData,
  type SceneObjects,
} from '../src/world/build';
import { openChunk } from '../src/route/container';
import { chunk } from './madeUp';

const CENTERLINE = Float32Array.from({ length: 102 }, (_, i) => (i % 2 ? 750 : 500 + (i >> 1) * 10));
async function data(keyName = '1_1', objects: Partial<SceneObjects> = {}, landCover = 1): Promise<ChunkData> {
  const p = await openChunk((await chunk(keyName, objects, landCover)).buffer as ArrayBuffer);
  return {
    keyName,
    heights: new Uint16Array(p['heights.u16']!.buffer),
    landCover: p['landCover.u8']!,
    objects: JSON.parse(new TextDecoder().decode(p['objects.json']!)),
    centerline: CENTERLINE,
  };
}
const items = (a: Float32Array) => Array.from({ length: a.length / TREE }, (_, i) => Array.from(a.subarray(i * TREE, i * TREE + TREE)));

test('the same chunk always gives the same result', async () => {
  const d = await data();
  expect(buildChunk(d).trees).toEqual(buildChunk(d).trees);
});
test('no tree near the roadway or outside its chunk', async () => {
  const a = items(buildChunk(await data()).trees);
  expect(a.length).toBeGreaterThan(3000);
  expect(Math.min(...a.map((t) => Math.abs(t[2]! - 250)))).toBeGreaterThan(3 + 4); // at 750 deep, 250 inside the chunk
  expect(a.every((t) => t[0]! >= 0 && t[0]! < SIDE && t[2]! >= 0 && t[2]! < SIDE)).toBe(true);
});
test('a new house only removes the trees it sits on', async () => {
  const a = await data(),
    b = await data();
  for (let f = 20; f < 30; f++) b.landCover.fill(GROUND.built, f * 200 + 40, f * 200 + 50);
  const withIt = new Set(items(buildChunk(b).trees).map(String)),
    before = items(buildChunk(a).trees),
    remainingCount = before.filter((t) => !withIt.has(String(t)));
  expect(remainingCount.length).toBeGreaterThan(5);
  expect(withIt.size).toBe(before.length - remainingCount.length);
  expect(remainingCount.every((t) => t[0]! >= 100 && t[0]! < 125 && t[2]! >= 50 && t[2]! < 75)).toBe(true);
});
test('the edges of two neighbouring chunks match and have a skirt', async () => {
  const a = buildChunk(await data('1_1')).meshes.ground!,
    b = buildChunk(await data('2_1')).meshes.ground!;
  const edge = (m: typeof a, x: number) => {
    const s = new Map<number, number[]>();
    for (let i = 0; i < m.pos.length; i += 3)
      if (m.pos[i] === x) (s.get(m.pos[i + 2]!) ?? s.set(m.pos[i + 2]!, []).get(m.pos[i + 2]!)!).push(m.pos[i + 1]!);
    return s;
  };
  const A = edge(a, 500),
    B = edge(b, 0);
  expect(A.size).toBeGreaterThan(20);
  for (const [z, ys] of A) {
    const o = B.get(z);
    if (!o) continue;
    expect(Math.max(...ys)).toBeCloseTo(Math.max(...o), 1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(2.9);
  }
});
test('the roadway sits above the terrain and measures what it says', async () => {
  const d = await data(),
    m = buildChunk(d).meshes.roadway!,
    l = reader(d);
  let width = 0;
  for (let i = 0; i < m.pos.length; i += 3) {
    const h = m.pos[i + 1]! - l.height(m.pos[i]!, m.pos[i + 2]!);
    expect(h).toBeGreaterThan(0);
    expect(h).toBeLessThan(0.3);
    width = Math.max(width, Math.abs(m.pos[i + 2]! - 250));
  }
  expect(width).toBeCloseTo(3);
});
test('the roadway faces up, and houses face outward and have roofs', async () => {
  const p = buildChunk(
    await data('1_1', {
      buildings: [
        {
          id: 'house-9',
          house: 9,
          footprint: [
            [600, 600],
            [612, 600],
            [612, 610],
            [600, 610],
          ],
          sides: 'lllc',
          n: 3,
          usage: 'dwelling',
          year: 1950,
          elevation: 95 + 0.02 * 100 + 4.9,
        },
      ],
    }),
  ).meshes;
  for (let i = 1; i < p.roadway!.nor.length; i += 3) expect(p.roadway!.nor[i]!).toBeGreaterThan(0.9);
  const e = p.buildings!;
  let roof = -1e9;
  for (let i = 0; i < e.pos.length; i += 3) {
    roof = Math.max(roof, e.pos[i + 1]!);
    const outside = (e.pos[i]! - 106) * e.nor[i]! + (e.pos[i + 2]! - 105) * e.nor[i + 2]!;
    expect(outside).toBeGreaterThan(-0.01);
  }
  expect(roof).toBeGreaterThan(95 + 9);
  expect(e.house).toHaveLength((e.pos.length / 3) * 4);
});
test('shrubs do not encroach on the roadway or appear on bridges', async () => {
  const p = buildChunk(await data());
  expect(p.verge.length).toBeGreaterThan(20);
  for (const l of p.verge) for (let i = 0; i < l.matrices.length; i += 16) expect(Math.abs(l.matrices[i + 14]! - 250)).toBeGreaterThan(3);
  const d = await data();
  d.objects.roadways![0]!.bridge = true;
  expect(buildChunk(d).verge).toHaveLength(0);
});
test('an empty chunk or one with odd data does not break', async () => {
  const d = await data('0_0', {
    roadways: [],
    buildings: [
      {
        id: 'x',
        house: 1,
        footprint: [
          [1, 1],
          [1, 1],
          [1, 1],
        ],
        sides: 'lll',
        n: 1,
        usage: 'dwelling',
        year: 0,
        elevation: 95,
      },
    ],
    rivers: [
      {
        id: 1,
        kind: 'river',
        points: [
          [0, 99.9, 0],
          [100, 99.9, 0],
        ],
      },
    ],
  });
  const p = buildChunk(d);
  expect(p.meshes.buildings).toBeUndefined();
  expect(p.meshes.river).toBeDefined();
  expect(p.meshes.river!.flow).toHaveLength(p.meshes.river!.pos.length);
  expect(transferables(p)).toContain(p.meshes.river!.flow!.buffer);
  for (const m of Object.values(p.meshes)) expect(m.pos.every(Number.isFinite) && m.nor.every(Number.isFinite)).toBe(true);
});
test('the single surface faces up and adds no skirt at the joint with its neighbour', async () => {
  const d = await data('0_0', {
      roadways: [],
      asphalt: { v: [0, 100, 0, 10, 100, 0, 10, 100, 10, 0, 100, 10], i: [0, 2, 1, 0, 3, 2] },
      marks: [
        [
          [2, 100, 2],
          [3, 100, 2],
          [3, 100, 3],
          [2, 100, 3],
        ],
        [
          [3, 100, 2],
          [2, 100, 2],
          [2, 100, 3],
          [3, 100, 3],
        ],
      ],
    }),
    p = buildChunk(d);
  const m = p.meshes.streets!,
    climbs = (g: typeof m, i: number) => {
      const v = [0, 1, 2].map((k) => g.idx[i + k]! * 3),
        [a, b, c] = v as [number, number, number];
      return (g.pos[b + 2]! - g.pos[a + 2]!) * (g.pos[c]! - g.pos[a]!) - (g.pos[b]! - g.pos[a]!) * (g.pos[c + 2]! - g.pos[a + 2]!);
    };
  expect(m.idx.length / 3).toBe(2 + 4); // two triangles and two sides with a skirt: the other two are chunk edges
  for (let i = 0; i < m.idx.length; i += 3) expect(climbs(m, i), `street ${i}`).toBeGreaterThan(0);
  for (let i = 0; i < 12; i += 3) expect(climbs(p.meshes.marks!, i), `stripe ${i}`).toBeGreaterThan(0);
});
test('a tall wall faces the road, which lies to its left', async () => {
  const d = await data('0_0', {
      roadways: [],
      walls: [
        {
          p: [
            [100, 95, 100],
            [110, 95, 100],
            [120, 95, 100],
          ],
          h: [4, 5, 5],
        },
      ],
    }),
    m = buildChunk(d).meshes.buildings!; // towards the east: the road, to the north
  let n = 0;
  for (let i = 0; i < m.pos.length; i += 3)
    if (Math.abs(m.nor[i + 1]!) < 0.1) {
      n++;
      expect(m.nor[i + 2]!).toBeLessThan(-0.9);
    }
  expect(n).toBe(8);
  for (let i = 0; i < m.idx.length; i += 3) {
    const v = [0, 1, 2].map((k) => m.idx[i + k]! * 3) as [number, number, number],
      q = (o: number, k: number) => m.pos[o + k]!,
      [a, b, c] = v,
      u = [0, 1, 2].map((k) => q(b, k) - q(a, k)),
      w = [0, 1, 2].map((k) => q(c, k) - q(a, k)),
      x = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    expect(x[0]! * m.nor[a]! + x[1]! * m.nor[a + 1]! + x[2]! * m.nor[a + 2]!).toBeGreaterThan(0);
  }
});
test('what was measured beside the roadway appears with its height, in place and with no shrubs going through it', async () => {
  const p = Array.from({ length: 41 }, (_, i) => [100 + i * 2, 95, 100] as [number, number, number]),
    high = (m: { pos: Float32Array }) => {
      let y = -Infinity;
      for (let i = 1; i < m.pos.length; i += 3) y = Math.max(y, m.pos[i]!);
      return y - 95;
    };
  const withIt = async (t: Edge['t'], h: number) => buildChunk(await data('0_0', { roadways: [], edges: [{ t, p, h: p.map(() => h) }] }));
  const m = await withIt('m', 0.8),
    c = await withIt('c', 2.4),
    q = await withIt('q', 0.75),
    b = await withIt('b', 1.1),
    v = await withIt('v', 1.8);
  expect(high(m.meshes.wall!)).toBeCloseTo(0.83, 2);
  expect(high(c.meshes.wall!)).toBeCloseTo(2.43, 2);
  expect(m.meshes.guardrail).toBeUndefined();
  expect(high(q.meshes.guardrail!)).toBeCloseTo(0.75, 2);
  expect(high(b.meshes.guardrail!)).toBeCloseTo(1.1, 2);
  expect(high(v.meshes.guardrail!)).toBeCloseTo(1.8, 2);
  for (const [x, n] of [
    [q, 21],
    [b, 41],
    [v, 21],
  ] as const)
    expect(x.meshes.posts!.pos.length / 24).toBe(n);
  // The crest always falls on the same texture meter: the moss goes there.
  const u = m.meshes.wall!,
    cover: number[] = [];
  for (let i = 0; i < u.pos.length / 3; i++) if (u.pos[i * 3 + 1]! > 95.7) cover.push(u.uv![i * 2 + 1]! * 1.9);
  expect(Math.min(...cover)).toBeCloseTo(CROWN_GEAR, 0);
  const street = {
    id: 'a',
    kind: 'secondary',
    width: 6,
    bridge: false,
    tunnel: false,
    s: 0,
    points: p.map(([x, y, z]) => [x, y, z - 4] as [number, number, number]),
    right: '0'.repeat(41),
    left: '0'.repeat(41),
  };
  const bushes = async (o: Partial<SceneObjects>) => {
    let n = 0;
    for (const l of buildChunk(await data('0_0', { roadways: [street], ...o })).verge)
      for (let i = 0; i < l.matrices.length; i += 16) if (Math.abs(l.matrices[i + 14]! - 100) < 0.2) n++;
    return n;
  };
  expect(await bushes({})).toBeGreaterThan(5);
  expect(await bushes({ edges: [{ t: 'm', p, h: p.map(() => 0.8) }] })).toBe(0);
});
test('a sidewalk ends in a dropped curb rather than a step', async () => {
  const points = Array.from({ length: 41 }, (_, i) => [100 + i * 2, 95, 100] as [number, number, number]),
    right = '0'.repeat(10) + '3'.repeat(20) + '0'.repeat(11);
  const m = buildChunk(
      await data('0_0', {
        roadways: [{ id: 'a', kind: 'residential', width: 6, bridge: false, tunnel: false, s: 0, points, right, left: '0'.repeat(41) }],
      }),
    ).meshes.sidewalk!,
    high = new Map<number, number>();
  for (let i = 0; i < m.pos.length; i += 3) {
    const x = Math.round(m.pos[i]!);
    high.set(x, Math.max(high.get(x) ?? -9, m.pos[i + 1]! - 95));
  }
  const xs = [...high.keys()].sort((a, b) => a - b);
  expect(high.get(xs[0]!)).toBeLessThan(0);
  expect(high.get(xs.at(-1)!)).toBeLessThan(0);
  expect(high.get(xs[1]!)).toBeCloseTo(0.15, 2);
});
test('the ballast does not go through the wall holding up the track', async () => {
  const straightLine = (z: number) => Array.from({ length: 21 }, (_, i) => [100 + i * 6, 96, z] as [number, number, number]),
    width = async (o: Partial<SceneObjects>) => {
      const m = buildChunk(await data('0_0', { roadways: [], tracksList: [{ id: 'v', points: straightLine(100) }], ...o })).meshes.ballast!;
      let a = Infinity,
        b = -Infinity;
      for (let i = 2; i < m.pos.length; i += 3) {
        a = Math.min(a, m.pos[i]!);
        b = Math.max(b, m.pos[i]!);
      }
      return [a, b] as const;
    };
  const [a, b] = await width({}),
    [c, d] = await width({ edges: [{ t: 'c', p: straightLine(97.5), h: straightLine(0).map(() => 1.5) }] });
  expect(a).toBeCloseTo(96.4);
  expect(b).toBeCloseTo(103.6);
  expect(c).toBeCloseTo(97.7);
  expect(d).toBeCloseTo(103.6);
});
test('two track segments that join end up at the same elevation, without moving their other ends', () => {
  const straightLine = (from: number, y: number) =>
      Array.from({ length: 12 }, (_, i) => [from + i * 6, y, 100] as [number, number, number]),
    v = [
      { id: 'a', points: straightLine(0, 20) },
      { id: 'b', points: straightLine(66, 20.8) },
    ],
    [a, b] = splice(v);
  expect(a!.points.at(-1)![1]).toBeCloseTo(20.4);
  expect(b!.points[0]![1]).toBeCloseTo(20.4);
  expect(a!.points[0]![1]).toBe(20);
  expect(b!.points.at(-1)![1]).toBe(20.8);
  expect(v[0]!.points.at(-1)![1]).toBe(20);
  expect(
    splice([
      { id: 'a', points: straightLine(0, 20) },
      { id: 'b', points: straightLine(66, 27) },
    ])[0]!.points.at(-1)![1],
  ).toBe(20);
});

describe('the track beside a higher road', () => {
  // Hillside dropping 5 m between x = 240 and 245, with the track 3 m from the foot: the 5 m mesh covered it in sawteeth.
  const heights = new Uint16Array(NODES * NODES).map((_, i) => ((i % NODES) - 5 <= 48 ? 1000 : 500)),
    objects = {
      base: 100,
      near: true,
      tracksList: [
        {
          id: 'v',
          points: [
            [243.5, 105.2, -5],
            [243.5, 105.2, 505],
          ] as [number, number, number][],
        },
      ],
    };
  it('the ground drops to the ballast and stays as it was at the sides', () => {
    const c = fitIn({ heights, objects }, 0, 0)!,
      { height } = reader({ heights, landCover: new Uint8Array(0), objects });
    for (let z = 1; z < 499; z += 7) {
      expect(c.elevation(243.5, z)).toBeLessThan(105);
      expect(c.elevation(238, z)).toBeCloseTo(height(238, z), 5);
      expect(c.elevation(250, z)).toBeCloseTo(height(250, z), 5);
    }
    // On the edge of the refined area the points lie on the coarse mesh: no cracks.
    for (const k of c.gridCells) {
      const f = Math.floor(k / 1000),
        q = k % 1000;
      if (!c.gridCells.has(f * 1000 + q - 1))
        for (let v = 0; v <= 5; v++) expect(c.elevation(q * 5, f * 5 + v)).toBeCloseTo(height(q * 5, f * 5 + v), 5);
    }
  });
  it('with no track, or with it on a bridge, nothing is touched', () => {
    expect(fitIn({ heights, objects: { base: 100, near: true } }, 0, 0)).toBeNull();
    expect(fitIn({ heights, objects: { ...objects, tracksList: [{ ...objects.tracksList[0]!, bridge: true }] } }, 0, 0)).toBeNull();
  });
});
test('a repeated point at the cut between chunks does not take the railing across the street', () => {
  const m = new Pile(),
    l: [number, number, number][] = [
      [0, 0, 0],
      [2, 0, 0],
      [4, 0, 0],
      [4, 0, 0],
    ];
  sweep(m, l, () => [
    [3, 0],
    [3.1, 1],
  ]);
  const g = m.mesh(true)!;
  for (let i = 0; i < g.pos.length; i += 3) expect(Math.abs(g.pos[i + 2]!)).toBeGreaterThan(2.9);
});
test('grass from one street does not grow on the asphalt of the one next to it', async () => {
  const track = (id: string, z: number) => ({
      id,
      kind: 'secondary',
      width: 4,
      bridge: false,
      tunnel: false,
      s: 0,
      points: Array.from({ length: 60 }, (_, i) => [550 + i * 2, 100, z] as [number, number, number]),
      right: '0'.repeat(60),
      left: '0'.repeat(60),
    }),
    t = buildChunk(await data('1_1', { roadways: [track('a', 750), track('b', 754.6)] }));
  let n = 0;
  for (const l of t.verge)
    for (let i = 0; i < l.matrices.length; i += 16) {
      const x = l.matrices[i + 12]! + 500,
        z = l.matrices[i + 14]! + 500;
      if (x < 552 || x > 666) continue;
      n++;
      for (const v of [750, 754.6]) expect(Math.abs(z - v)).toBeGreaterThan(1.95);
    }
  expect(n).toBeGreaterThan(200);
});
