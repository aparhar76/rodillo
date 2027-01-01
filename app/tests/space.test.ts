import { FIGURES } from '../src/space/neon';
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { describe, expect, test } from 'vitest';
import { openIndex, takeOut } from '../src/route/container';
import { Simulated } from '../src/trainer/simulated';
import { Session } from '../src/trainer/trainer';
import { Journey } from '../src/workout/journey';
import { bankAt, FIELDS, lane, mountRoute, pointAt, type Meta, type Route } from '../src/route/route';
import { createMeteor } from '../src/space/sky';
import { fenceAt, frameAt, pieces, starCount, sweep } from '../src/space/ribbon';
import { emptyLife } from '../src/space/world';
import type { Uniforms } from '../src/space/road';
import { createToys, newThrow, shellAt } from '../src/space/toys';
import { meta, route } from './madeUp';
import { folder, spaceRoutes } from './realRoutes';

/** Two laps of a flat circle of 100 m radius, turning right. */
function circle(laps = 2): Route {
  const n = 314,
    lap = 2 * Math.PI * 100,
    e = new Float32Array((n * laps + 1) * FIELDS);
  for (let i = 0; i <= n * laps; i++) {
    const a = (i / n) * 2 * Math.PI;
    e.set([600 - 100 * Math.cos(a), 50, 600 - 100 * Math.sin(a), 0, 10], i * FIELDS);
  }
  return mountRoute(
    meta({
      chunks: [],
      segments: null,
      extent: lap * laps,
      step: lap / n,
      world: { kind: 'space', lap, gates: [], rails: [{ start: 0, until: lap, kind: 'neon' }], bodies: [] },
    }),
    e,
    null,
  );
}
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));

test('a route on the ground has no banking and keeps its lane', () => {
  const r = route();
  expect(r.bank).toBeUndefined();
  expect(bankAt(r, 300)).toBe(0);
  expect(lane(r, 300)).toBeCloseTo(6 * 0.31);
  expect(pointAt(r, 300, 3).y).toBe(pointAt(r, 300).y);
});
test('in a right-hand bend the right side drops, no more than a rider would lean', () => {
  const r = circle();
  expect(bankAt(r, 300)).toBeGreaterThan(0.04);
  expect(bankAt(r, 300)).toBeLessThanOrEqual(0.15);
  expect(pointAt(r, 300, 4).y).toBeLessThan(pointAt(r, 300, -4).y);
});
test('the lap closes without a step, whether it is ridden once or several times', () => {
  for (const r of [circle(1), circle(2)]) {
    const lap = r.world!.lap;
    expect(gap(frameAt(r, 0).p, frameAt(r, lap).p)).toBeLessThan(0.05);
    for (let s = 0; s < lap; s += 1) expect(gap(frameAt(r, s).p, frameAt(r, s + 1).p)).toBeLessThan(1.1);
  }
  const r = circle(2),
    a = frameAt(r, 0.01),
    b = frameAt(r, r.world!.lap - 0.01);
  expect(gap(a.right, b.right)).toBeLessThan(0.02);
});
test('the roadway faces up and its pieces join', () => {
  const r = circle(),
    flat = (h: number) =>
      [
        [-h, 0, 0, 1],
        [h, 0, 0, 1],
      ] as const,
    [p, q] = pieces(0, r.world!.lap, 90).map(([a, b]) => sweep(r, a, b, 2, flat));
  const at = (s: NonNullable<typeof p>, i: number) => [0, 1, 2].map((c) => s.pos[i * 3 + c]! + s.at[c]!);
  expect(gap(at(p!, p!.pos.length / 3 - 1), at(q!, 1))).toBeLessThan(0.01);
  const [a, b, c] = [0, 1, 2].map((k) => at(p!, p!.idx[k]!)),
    u = b!.map((v, i) => v - a![i]!),
    v = c!.map((w, i) => w - a![i]!);
  expect(u[2]! * v[0]! - u[0]! * v[2]!).toBeGreaterThan(0);
  expect(p!.nor[1]).toBeGreaterThan(0.95);
});
test('the road knows where the stars of its fence are, and that there are none by a plain rail', () => {
  const rails = [
      { start: 0, until: 100, kind: 'neon' },
      { start: 100, until: 290, kind: 'stars' },
      { start: 290, until: 400, kind: 'neon' },
    ],
    n = starCount(rails[1]!);
  expect(n).toBe(100);
  for (const i of [0, 41, n - 1]) {
    const [count, there] = fenceAt(rails, 100 + ((i + 0.5) * 190) / n);
    expect(count).toBeCloseTo(i + 0.5);
    expect(there).toBe(1);
  }
  expect(fenceAt(rails, 50)[1]).toBe(0);
  expect(fenceAt(rails, 291)[1]).toBe(0);
  expect(fenceAt([rails[0]!], 50)).toEqual([0, 0]);
});
test('shooting stars are rare, short and always ahead', () => {
  const heading = 2.4,
    q = createMeteor(() => 0.5);
  let shown = 0,
    seen = 0;
  for (let t = 0; t < 120; t += 1 / 30) {
    const before = q.mesh.visible;
    q.move(1 / 30, heading);
    if (q.mesh.visible) shown += 1 / 30;
    if (q.mesh.visible && !before) {
      seen++;
      for (const k of ['uFrom', 'uTo'] as const) {
        const d = q.mesh.material.uniforms[k]!.value as { x: number; y: number; z: number };
        expect(d.x * Math.sin(heading) - d.z * Math.cos(heading)).toBeGreaterThan(0.75);
        expect(d.y).toBeGreaterThan(0);
      }
    }
  }
  expect(seen).toBeGreaterThan(5);
  expect(seen).toBeLessThan(15);
  expect(shown / 120).toBeLessThan(0.12);
  q.closeUp();
});
test('nobody else is out there', () => {
  const l = emptyLife();
  expect(l.traffic.vehicles).toEqual([]);
  expect(l.step.d).toBe(Infinity);
});
test('every neon sign fits in its square', () => {
  for (const [name, tubes] of Object.entries(FIGURES))
    for (const [hue, points] of tubes) {
      expect(hue, name).toBeLessThan(1);
      expect(points.length, name).toBeGreaterThan(1);
      for (const q of points.flat()) expect(Math.abs(q), name).toBeLessThanOrEqual(1);
    }
});
test('a shell goes by on either side without ever touching the line of the rider or leaving the road', () => {
  for (const side of [-1, 1] as const)
    for (const from of ['behind', 'ahead'] as const)
      for (const a of [0, 0.999])
        for (const b of [0, 0.999]) {
          const dice = [a, b],
            thrown = newThrow(from, side, () => dice.shift()!);
          let passed = false,
            bounced = false,
            before = shellAt(thrown, 0, 5, 1).d;
          for (let t = 0; t < 30; t += 0.03) {
            const q = shellAt(thrown, t, 5, 1);
            expect(side * (q.x - 1)).toBeGreaterThan(1.3); // of which 0.39 is shell
            expect(Math.abs(q.x)).toBeLessThan(5 - 0.39);
            if (Math.sign(before) !== Math.sign(q.d)) passed = true;
            bounced ||= q.bounced;
            before = q.d;
            if (q.gone) break;
          }
          expect(passed && bounced).toBe(true);
        }
});
test('shells are thrown to both sides', () => {
  const r = circle(),
    seen = new Set<number>();
  for (const dice of [0.2, 0.8]) {
    const toys = createToys(r, { uTime: { value: 0 } } as unknown as Uniforms, () => dice),
      shell = toys.group.children[0]!;
    toys.toss('behind');
    toys.move(0, 29, 1 / 30);
    const f = frameAt(r, -14);
    seen.add(
      Math.sign(
        shell.position
          .clone()
          .sub(new Vector3(...f.p))
          .dot(new Vector3(...f.right)) - 1,
      ),
    );
  }
  expect([...seen].sort()).toEqual([-1, 1]);
});
test('a prize is told once when it is ridden through, and so is each thing a shell does', () => {
  const r = circle(),
    heard: string[] = [];
  r.world!.prizes = [60];
  const u = { uTime: { value: 0 } } as unknown as Uniforms,
    toys = createToys(
      r,
      u,
      () => 0.5,
      (what) => heard.push(what),
    );
  let m = 0;
  const ride = (seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 30) toys.move((m += 8 / 30), 29, 1 / 30);
  };
  ride(8.5);
  expect(heard).toEqual(['prize']);
  toys.toss('behind');
  ride(8);
  expect(heard).toEqual(['prize', 'pass', 'bounce', 'break']);
  // A hitch of several meters does not skip the prize of the next lap, which is back by then.
  ride(7);
  m = 2 * Math.PI * 100 + 58;
  toys.move(m, 60, 1 / 30);
  toys.move((m += 8), 60, 0.5);
  expect(heard.at(-1)).toBe('prize');
  toys.closeUp();
});
describe.skipIf(!spaceRoutes.length).each(spaceRoutes.length ? spaceRoutes : ['none'])('circuit %s', (fileName) => {
  test('is ridden from start to finish with the slope, through every lap', async () => {
    const f = new Blob([readFileSync(new URL(fileName, folder))]),
      c = await openIndex(f),
      extracts = async (k: string) => (await takeOut(f, c, k)).buffer as ArrayBuffer,
      r = mountRoute(
        JSON.parse(new TextDecoder().decode(await extracts('route.json'))) as Meta,
        new Float32Array(await extracts('centerline.f32')),
        null,
      );
    let t = 0;
    const s = new Session(new Simulated(() => t), () => t),
      a = { weight: 71, bike: 9, minimum: 90, adjustment: 0, ftp: 220, maxHeartRate: 185 };
    await s.connect();
    const x = new Journey(r, s, { kind: 'gradient', scale: 100 }, a, 0, () => t),
      sent: number[] = [];
    while (x.state !== 'ended' && t < 3 * 3600e3) {
      for (let k = 0; k < 30; k++) x.onFrame(1 / 30);
      t += 1000;
      await s.tick();
      await x.tick({ watts: 170, rpm: 85, ppm: null });
      if (s.confirmed?.kind === 'gradient') sent.push(s.confirmed.value);
    }
    expect(x.state).toBe('ended');
    expect(x.done).toBeCloseTo(r.extent, 0);
    expect(Math.min(...sent)).toBeGreaterThanOrEqual(-10);
    expect(Math.max(...sent)).toBeLessThanOrEqual(16);
    // The rider never jumps, not even from one lap to the next.
    let p = pointAt(r, 0, lane(r, 0));
    for (let m = 1; m < r.extent; m++) {
      const q = pointAt(r, m, lane(r, m));
      expect(Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z)).toBeLessThan(1.15);
      p = q;
    }
  }, 30_000);
});
