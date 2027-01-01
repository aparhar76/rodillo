import { expect, test } from 'vitest';
import { MARGIN, NODES, SIDE, STEP } from '../src/world/build';
import { along, refine, RIBBON, ribbons, sheetFlow, shoreline } from '../src/world/flow';

/** A straight river 40 m wide that crosses two chunks from west to east and drops 1 %, except for a flat pool from `pool` on. */
const pool = 700,
  level = (x: number) => 200 - 0.01 * Math.min(x, pool);
function chunk(x0: number) {
  const v: number[] = [],
    i: number[] = [],
    n = SIDE / 4;
  for (let k = 0; k <= n; k++) for (const z of [230, 270]) v.push(k * 4, level(x0 + k * 4), z);
  for (let k = 0; k < n; k++) i.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
  const heights = new Uint16Array(NODES * NODES);
  for (let f = 0; f < NODES; f++)
    for (let c = 0; c < NODES; c++) {
      const x = x0 + (c - MARGIN) * STEP,
        z = (f - MARGIN) * STEP,
        hollow = x > 300 && x < 330 ? 1.5 : 0;
      heights[f * NODES + c] = Math.round((Math.abs(z - 250) <= 20 ? level(x) - 0.7 - hollow : level(x) + 1.5) * 100 - 18000);
    }
  const shore = shoreline(v, i),
    sheet = refine(v, i, shore);
  return { v, i, shore, sheet, flow: sheetFlow(sheet.v, shore, { heights, base: 180 }) };
}
const area = (v: number[], i: number[]) => {
  let a = 0;
  for (let k = 0; k < i.length; k += 3) {
    const [p, q, r] = [i[k]! * 3, i[k + 1]! * 3, i[k + 2]! * 3];
    a += ((v[q + 2]! - v[p + 2]!) * (v[r]! - v[p]!) - (v[q]! - v[p]!) * (v[r + 2]! - v[p + 2]!)) / 2;
  }
  return a;
};

test('the sheet gains points in the middle, covers the same and opens no crack', () => {
  const { v, i, shore, sheet } = chunk(0);
  expect(area(sheet.v, sheet.i)).toBeCloseTo(area(v, i), 3);
  expect(shoreline(sheet.v, sheet.i)).toHaveLength(shore.length);
  let middle = 0;
  for (let k = 0; k < sheet.v.length; k += 3) if (Math.abs(sheet.v[k + 2]! - 250) < 1) middle++;
  expect(middle).toBeGreaterThan(80);
  expect(sheet.i.length).toBeLessThan(i.length * 8);
});

test('the water runs downhill along its banks, a hollow in the bed does not turn it, and the pool follows', () => {
  for (const x0 of [0, SIDE]) {
    const { sheet, flow } = chunk(x0);
    for (let k = 0; k < flow.length; k += 3) {
      const x = sheet.v[k]!;
      if (x < 26 || x > SIDE - 26) continue;
      expect(flow[k]!).toBeGreaterThan(0.2);
      expect(Math.abs(flow[k + 1]!)).toBeLessThan(0.1 * flow[k]!);
      if (x0 + x < pool - 50) expect(flow[k]!).toBeCloseTo(1.4, 1);
      if (x0 + x > pool + 50) expect(flow[k]!).toBeLessThan(0.6);
    }
  }
});

test('both sides of a seam get the same water', () => {
  const [a, b] = [chunk(0), chunk(SIDE)],
    at = ({ sheet, flow }: typeof a, x: number) =>
      new Map(flow.flatMap((_, k) => (k % 3 || sheet.v[k] !== x ? [] : [[sheet.v[k + 2]!, flow.slice(k, k + 3)] as const]))),
    left = at(a, SIDE),
    right = at(b, 0);
  let seen = 0;
  for (const [z, f] of left) {
    const g = right.get(z);
    if (!g) continue;
    seen++;
    f.forEach((q, k) => expect(g[k]).toBeCloseTo(q, 6));
  }
  expect(seen).toBeGreaterThan(1);
});

test('the shore distance grows from the waterline to the middle', () => {
  const { sheet, flow } = chunk(0);
  for (let k = 0; k < flow.length; k += 3) {
    if (sheet.v[k]! < 25 || sheet.v[k]! > SIDE - 25) continue;
    expect(flow[k + 2]!).toBeCloseTo(20 - Math.abs(sheet.v[k + 2]! - 250) - 5.8, 3);
  }
});

test('opposite banks agree on their direction', () => {
  const [x, z] = along([[0, 0, 100, 100], [140, 100, 40, 0]], 60, 45);
  expect(Math.abs(x - z)).toBeLessThan(0.01);
});

/** Ground with a channel 10 m wide along x, 1 m deep, that drops 1 %. */
const channel = (x: number, z: number) => 100 - 0.01 * x + Math.min(1, Math.max(0, (Math.abs(z - 250) - 5) / 3)),
  line = (from: number, to: number): [number, number, number][] => [from, (from + to) / 2, to].map((x) => [x, 100 - 0.01 * x, 250]);

test('a narrow river lies on the ground, runs down its line and is dry past its banks', () => {
  const { pos, flow, idx } = ribbons([{ p: line(0, 500), half: 6, lift: 0.15 }], channel);
  expect(flow).toHaveLength(pos.length);
  expect(Math.max(...idx)).toBeLessThan(pos.length / 3);
  for (let k = 0; k < pos.length; k += 3) {
    const [x, y, z] = [pos[k]!, pos[k + 1]!, pos[k + 2]!],
      off = Math.abs(z - 250);
    expect(y).toBeGreaterThan(channel(x, z));
    expect(flow[k]!).toBeGreaterThan(1);
    if (off < 4.5) expect(flow[k + 2]! - RIBBON).toBeGreaterThan(0.4);
    if (off > 7) expect(flow[k + 2]! - RIBBON).toBeLessThan(-1);
  }
});

test('a loose end closes in mud, and a seam or another river does not', () => {
  const end = (list: Parameters<typeof ribbons>[0], x: number) => {
    const { pos, flow } = ribbons(list, channel);
    return Math.max(...flow.filter((_, k) => k % 3 === 2 && Math.abs(pos[k - 2]! - x) < 0.1)) - RIBBON;
  };
  const river = (from: number, to: number) => ({ p: line(from, to), half: 6, lift: 0.15 });
  expect(end([river(100, 500)], 100)).toBeLessThan(-1);
  expect(end([river(100, 500)], 500)).toBeGreaterThan(1);
  expect(end([river(100, 300), river(300, 500)], 300)).toBeGreaterThan(1);
});

test('where the ground covers the line there is neither water nor mud', () => {
  const { flow, idx } = ribbons([{ p: line(0, 500), half: 6, lift: 0.15 }], (x) => 101.6 - 0.01 * x);
  expect(Math.max(...flow.filter((_, k) => k % 3 === 2)) - RIBBON).toBeLessThan(-3);
  expect(idx).toHaveLength(0);
});

test('a sheet with needle-flat triangles is cut a finite number of times and stays whole', () => {
  // Three points in line, as the coast has them: halving the wrong side of such a triangle gives it back for ever.
  let seed = 7;
  const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 300; n++) {
    const long = 20 + 30 * rng(),
      v = [0, 0, 0, long, 0, 0, long * (0.3 + 0.4 * rng()), 0, 0, long * rng(), 0, 15 + 10 * rng(), long * rng(), 0, -15 - 10 * rng()],
      i = [0, 1, 2, 0, 2, 3, 2, 1, 3, 1, 0, 4],
      x = long * rng(),
      z = 4 * rng() - 2,
      cut = refine(v, i, [[x, z, x + 1, z]]),
      area = (m: { v: readonly number[]; i: readonly number[] }) => {
        let a = 0;
        for (let k = 0; k < m.i.length; k += 3) {
          const [p, q, r] = [m.i[k]!, m.i[k + 1]!, m.i[k + 2]!].map((o) => [m.v[o * 3]!, m.v[o * 3 + 2]!]) as [number[], number[], number[]];
          a += Math.abs((q[0]! - p[0]!) * (r[1]! - p[1]!) - (q[1]! - p[1]!) * (r[0]! - p[0]!)) / 2;
        }
        return a;
      };
    expect(cut.i.length / 3).toBeLessThan(2000);
    expect(area(cut)).toBeCloseTo(area({ v, i }), 3);
  }
});
