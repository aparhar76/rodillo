import { beforeEach, expect, test } from 'vitest';
import {
  commandAt,
  Protection,
  expectedHeartRate,
  tone,
  segmentAt,
  sentSegments,
  heartRateZone,
  wattsZone,
  type Settings,
} from '../src/workout/target';
import { Session } from '../src/trainer/trainer';
import { Simulated } from '../src/trainer/simulated';
import { route } from './madeUp';

const A: Settings = { weight: 75, bike: 9, minimum: 90, adjustment: 0, ftp: 200, maxHeartRate: 190 };
const withIt = (watts: number, intensity = 100, a: Partial<Settings> = {}) =>
  commandAt(route({ segments: [{ start: 0, until: 1000, watts }] }), 10, { kind: 'erg', intensity }, { ...A, ...a }).value;
test('the minimum is applied after the intensity, and nothing exceeds 400 W', () => {
  expect(withIt(70)).toBe(90);
  expect(withIt(100, 80)).toBe(90);
  expect(withIt(100, 120)).toBe(120);
  expect(withIt(200, 100, { adjustment: 3 })).toBe(206);
  expect(withIt(380, 120)).toBe(400);
});
test('slope is scaled and clamped', () => {
  const r = route(),
    en = (p: number, scale: number) => {
      r.centerline.fill(p);
      return commandAt(r, 10, { kind: 'gradient', scale }, A).value;
    };
  expect(en(6, 50)).toBe(3);
  expect(en(-12, 50)).toBe(-6);
  expect(en(30, 100)).toBe(16);
});
test('without measured watts there is no ERG', () => {
  expect(() => commandAt(route({ segments: null }), 0, { kind: 'erg', intensity: 100 }, A)).toThrow('This route has no measured watts');
});
test('segments the minimum levels out become a single one', () => {
  const t = sentSegments(
    route({
      segments: [
        { start: 0, until: 300, watts: 60 },
        { start: 300, until: 600, watts: 80 },
        { start: 600, until: 1000, watts: 150 },
      ],
    }),
    100,
    A,
  );
  expect(t.map((x) => [x.start, x.until, x.watts])).toEqual([
    [0, 600, 90],
    [600, 1000, 150],
  ]);
  expect(segmentAt(t, 100)).toMatchObject({ i: 0, remaining: 500, next: { watts: 150 } });
  expect(segmentAt(t, 1000)).toMatchObject({ i: 1, remaining: 0, next: null });
});

let t = 0,
  r: Simulated,
  s: Session;
const idle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const ticks = async (n: number) => {
  const v: number[] = [];
  for (let i = 0; i < n; i++) {
    t += 1000;
    await s.tick();
    await idle();
    v.push(s.confirmed!.value);
  }
  return v;
};
beforeEach(async () => {
  t = 0;
  r = new Simulated(() => t);
  s = new Session(r, () => t);
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
});
test('a 10 s ramp spreads the change', async () => {
  await s.send({ kind: 'watts', value: 200 }, 10);
  expect(s.confirmed!.value).toBe(110);
  expect(await ticks(9)).toEqual([120, 130, 140, 150, 160, 170, 180, 190, 200]);
});
test('a small change goes up watt by watt and arrives', async () => {
  await s.send({ kind: 'watts', value: 105 }, 10);
  const v = [s.confirmed!.value, ...(await ticks(10))];
  expect(v.at(-1)).toBe(105);
  for (let i = 1; i < v.length; i++) expect(v[i]! - v[i - 1]!).toBeLessThanOrEqual(1);
});
test('after a dropout with a ramp requested it starts from 100 W', async () => {
  await s.send({ kind: 'watts', value: 200 }, 10);
  await ticks(12);
  r.fall();
  t += 2000;
  await s.tick();
  await idle();
  await ticks(1);
  expect(s.confirmed!.value).toBe(100);
});
test('a slope requested with a ramp changes by one point per second', async () => {
  await s.send({ kind: 'gradient', value: 0 });
  await s.send({ kind: 'gradient', value: 3 }, 10);
  expect([s.confirmed!.value, ...(await ticks(6))]).toEqual([0, 1, 2, 3, 3, 3, 3]);
  let before = s.confirmed!.value;
  for (let i = 0; i < 12; i++) {
    t += 1000;
    await s.tick();
    await idle();
    await s.send({ kind: 'gradient', value: 6 + (i % 5) }, 10);
    await idle();
    expect(Math.abs(s.confirmed!.value - before)).toBeLessThanOrEqual(1);
    before = s.confirmed!.value;
  } // even if the goal changes every second
});

const o = { kind: 'watts', value: 200 } as const,
  tape = (p: Protection, rpm: (number | null)[], t0 = 0) => rpm.map((v, i) => p.adjust(o, v, t0 + i * 1000).value);
test('49 rpm for 3 s eases off to 60 %, and 2 s does not', () => {
  expect(tape(new Protection(), [49, 49, 49, 49])).toEqual([200, 200, 200, 120]);
  expect(tape(new Protection(), [49, 49, 49, 80, 49, 49, 49])).toEqual(Array(7).fill(200));
});
test('it never eases off below 50 W', () => {
  const p = new Protection();
  for (let i = 0; i < 4; i++) p.adjust({ kind: 'watts', value: 70 }, 40, i * 1000);
  expect(p.adjust({ kind: 'watts', value: 70 }, 40, 5000).value).toBe(50);
});
test('after holding 65 rpm again for 3 s it returns over 10 s', () => {
  const p = new Protection();
  tape(p, [40, 40, 40, 40]);
  const v = tape(p, Array(15).fill(80), 4000);
  expect(v.slice(0, 4)).toEqual([120, 120, 120, 120]);
  expect(v[8]).toBe(160);
  expect(v[13]).toBe(200);
  expect(p.activeOne).toBe(false);
});
test('a stop or a trainer without cadence triggers nothing', () => {
  expect(tape(new Protection(), [0, 0, 0, 0, 0])).toEqual(Array(5).fill(200));
  expect(tape(new Protection(), [null, null, null, null, null])).toEqual(Array(5).fill(200));
});
test('power and heart rate zones', () => {
  expect([110, 111, 150, 180, 210, 240, 300, 301].map((w) => wattsZone(w, 200))).toEqual([1, 2, 2, 3, 4, 5, 6, 7]);
  expect([114, 115, 152, 171, 172].map((p) => heartRateZone(p, 190))).toEqual([1, 2, 3, 4, 5]);
});
test('if cadence collapses while it was coming back, it eases off again', () => {
  const p = new Protection();
  tape(p, [40, 40, 40, 40]);
  expect(tape(p, [80, 80, 80, 80, 80, 80, 40, 40], 4000).slice(-3)).toEqual([136, 120, 120]);
});
test('a rejection halfway up a ramp is retried after 10 s and the ramp finishes', async () => {
  await s.send({ kind: 'watts', value: 200 }, 10);
  await ticks(3);
  r.refuse = true;
  await ticks(1);
  r.refuse = false;
  const n = r.sentCommands.length;
  await ticks(5);
  expect(r.sentCommands.length).toBe(n);
  await ticks(20);
  expect(s.confirmed!.value).toBe(200);
  expect(s.notice).toBe('');
});
test('expected heart rate comes from the watts of the last 3 minutes', () => {
  const f = (obj: number | null, w: number, n: number) => Array.from({ length: n }, () => ({ obj, w }));
  expect(expectedHeartRate(f(155, 97, 200), 212, 185)).toEqual({ from: 148, to: 167, pavement: true });
  expect(expectedHeartRate(f(null, 100, 60), 212, 185)).toEqual({ from: 131, to: 149, pavement: false });
  expect(expectedHeartRate([...f(300, 0, 500), ...f(155, 0, 180)], 212, 185)).toMatchObject({ from: 148 });
  expect(expectedHeartRate(f(400, 0, 200), 212, 185)!.to).toBe(185);
  expect(expectedHeartRate([], 212, 185)).toBeNull();
});
test('green when close, yellow when off, red when far off', () => {
  expect([100, 114, 120, 131, 60].map((w) => tone(w, 85, 115, 15))).toEqual(['okay', 'okay', 'middle', 'badly', 'badly']);
});
