import type { BufferGeometry } from 'three';
import { Vector3 } from 'three';
import { expect, test } from 'vitest';
import { bicycle, bottomBracket, CENTERLINE, CRANK, DOWN_HAND, FRONT_WHEEL, REAR_WHEEL, WHEEL, wheel } from '../src/valley/bicycle';
import { HAND } from '../src/valley/body';
import { chainRun } from '../src/valley/loft';
import { C, color } from '../src/valley/parts';

const points = (g: BufferGeometry) => {
    const q = g.getAttribute('position');
    return Array.from({ length: q.count }, (_, i) => new Vector3().fromBufferAttribute(q, i));
  },
  triangles = (g: BufferGeometry) => g.index!.count / 3,
  BIKE = points(bicycle()),
  ROLLS = points(wheel()),
  TURNS = points(bottomBracket());

test('the bike stays where the rider is posed to touch it', () => {
  // Saddle: its top, along the stretch where the pelvis sits.
  for (const z of [0.15, 0.2, 0.25, 0.3, 0.35]) {
    const top = Math.max(...BIKE.filter((p) => Math.abs(p.z - z) < 0.03 && p.y > 0.86).map((p) => p.y));
    expect(top).toBeGreaterThan(0.91);
    expect(top).toBeLessThan(0.925);
  }
  for (const s of [-1, 1]) {
    // The hood passes under the palm and rises in front of it.
    const hood = BIKE.filter((p) => Math.abs(p.x - s * 0.203) < 0.03 && p.y > 0.93);
    expect(Math.min(...hood.map((p) => p.distanceTo(HAND(s))))).toBeLessThan(0.05);
    expect(hood.some((p) => p.y > 1 && p.z < HAND(s).z - 0.09)).toBe(true);
    expect(Math.min(...BIKE.map((p) => p.distanceTo(DOWN_HAND(s))))).toBeLessThan(0.05);
    const pedal = new Vector3(s * 0.112, -s * CRANK, 0);
    expect(Math.min(...TURNS.map((p) => p.distanceTo(pedal)))).toBeLessThan(0.02);
  }
});
test('the wheel is as big as the road expects, and round', () => {
  const far = ROLLS.map((p) => Math.hypot(p.y, p.z));
  expect(Math.max(...far)).toBeCloseTo(WHEEL, 3);
  expect(Math.max(...ROLLS.map((p) => Math.abs(p.x)))).toBeLessThan(0.05);
});
test('wheels and cranks turn without touching the frame', () => {
  for (const z of [REAR_WHEEL, FRONT_WHEEL])
    for (const p of BIKE) {
      const d = Math.hypot(p.y - WHEEL, p.z - z);
      if (d > 0.265 && d < WHEEL + 0.003) expect(Math.abs(p.x), p.toArray().join()).toBeGreaterThan(0.0155);
    }
  // Every ring of the crank arms against whatever is still at that distance from the axle.
  const inner = (from: number, to: number) =>
    Math.min(
      ...TURNS.filter((p) => Math.abs(p.x) > 0.055 && Math.hypot(p.y, p.z) > from - 0.03 && Math.hypot(p.y, p.z) < to + 0.03).map((p) =>
        Math.abs(p.x),
      ),
    );
  for (let d = 0.05; d < CRANK; d += 0.02) {
    const arm = inner(d, d + 0.02);
    for (const p of BIKE) {
      const e = Math.hypot(p.y - CENTERLINE.y, p.z - CENTERLINE.z);
      if (e >= d && e < d + 0.02) expect(Math.abs(p.x), p.toArray().join()).toBeLessThan(arm);
    }
  }
});
test('the chain closes, with an even number of links half an inch long', () => {
  const run = chainRun(
    [
      { c: new Vector3(0, 0, 0), r: 0.1, way: 1 },
      { c: new Vector3(0, -0.09, 0.4), r: 0.025, way: 1 },
      { c: new Vector3(0, -0.03, 0.385), r: 0.023, way: -1 },
      { c: new Vector3(0, 0.06, 0.415), r: 0.034, way: 1 },
    ],
    0.0127,
  );
  expect(run.length % 2).toBe(0);
  run.forEach((p, i) => {
    const link = p.distanceTo(run[(i + 1) % run.length]!);
    expect(link).toBeGreaterThan(0.0115);
    expect(link).toBeLessThan(0.0128);
  });
});
test('every surface has its shine, the frame can be repainted and it all stays lightweight', () => {
  const parts = [bicycle(), wheel(), bottomBracket()],
    paint = color(C.onFrame).toArray().map(Math.fround).join();
  for (const g of parts) {
    const s = g.getAttribute('surface');
    for (let i = 0; i < s.count; i++) expect(s.getX(i)).toBeGreaterThan(0);
    expect([...g.getAttribute('normal').array].every(Number.isFinite)).toBe(true);
  }
  const c = parts[0]!.getAttribute('color');
  expect(
    Array.from({ length: c.count }, (_, i) => [c.getX(i), c.getY(i), c.getZ(i)].join()).filter((k) => k === paint).length,
  ).toBeGreaterThan(1000);
  expect(triangles(parts[0]!) + 2 * triangles(parts[1]!) + triangles(parts[2]!)).toBeLessThanOrEqual(22000);
  expect(triangles(bicycle(0.5))).toBeLessThan(triangles(parts[0]!) * 0.6);
  expect(bicycle()).not.toBe(parts[0]); // each rider paints its own copy
});
