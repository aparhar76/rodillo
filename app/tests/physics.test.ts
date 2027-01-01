import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { Journey } from '../src/workout/journey';
import { sentSegments } from '../src/workout/target';
import { Session } from '../src/trainer/trainer';
import { Simulated } from '../src/trainer/simulated';
import { advanceBy, calibrate, durationText, actualWatts, type Body } from '../src/workout/physics';
import { openIndex, takeOut } from '../src/route/container';
import { mountRoute, type Meta } from '../src/route/route';
import { route } from './madeUp';
import { poweredRoutes, folder } from './realRoutes';

const C: Body = { mass: 80, dragArea: 0.32 },
  behindOf = (s: number, w: number, p: number, v = 0, dt = 0.033) => {
    for (let t = 0; t < s; t += dt) v = advanceBy(v, w, p, C, dt);
    return v;
  };
test('160 W on the flat settle at 30.9 km/h', () => {
  expect(Math.abs(behindOf(400, 160, 0) * 3.6 - 30.9)).toBeLessThan(0.3);
});
test('without pedalling on the flat it always slows and is never negative', () => {
  let v = 8;
  for (let i = 0; i < 2000; i++) {
    const q = advanceBy(v, 0, 0, C, 0.1);
    expect(q).toBeLessThanOrEqual(v);
    expect(q).toBeGreaterThanOrEqual(0);
    v = q;
  }
  expect(v).toBe(0);
});
test('downhill it speeds up on its own to a steady speed', () => {
  const a = behindOf(20, 0, -5),
    b = behindOf(300, 0, -5),
    c = behindOf(400, 0, -5);
  expect(a).toBeGreaterThan(3);
  expect(b).toBeGreaterThan(a);
  expect(Math.abs(b - c)).toBeLessThan(0.01);
});
test('the frame rate makes no difference', () => {
  const a = behindOf(60, 200, 1, 0, 0.033),
    b = behindOf(60, 200, 1, 0, 0.1);
  expect(Math.abs(a / b - 1)).toBeLessThan(0.01);
});
test('watts that are not a number count as zero', () => {
  expect(advanceBy(5, NaN, 0, C, 0.1)).toBe(advanceBy(5, 0, 0, C, 0.1));
});
test('calibrating recovers the resistance the route was built with', () => {
  const extent = 20000,
    step = 2,
    centerline = new Float32Array((extent / step + 1) * 5);
  for (let i = 0; i < centerline.length / 5; i++) centerline.set([i * step, 0, 0, Math.sin(i / 400) * 2, 6], i * 5);
  const real = Float32Array.from({ length: (extent / 10 + 1) * 2 }, (_, i) => (i % 2 ? 160 : 0)),
    r = { ...route({ extent }), centerline, real },
    t = durationText(r, () => 160, { mass: 80, dragArea: 0.45 });
  real[real.length - 2] = t;
  expect(Math.abs(calibrate(r, 80).dragArea - 0.45)).toBeLessThan(0.01);
  real[real.length - 2] = t / 3;
  expect(calibrate(r, 80)).toEqual({ dragArea: 0.25, limit: true });
  real[real.length - 2] = t * 3;
  expect(calibrate(r, 80)).toEqual({ dragArea: 0.7, limit: true });
  expect(calibrate({ ...r, real: null }, 80)).toEqual({ dragArea: 0.32, limit: false });
});
const routes = poweredRoutes;
describe.skipIf(!routes.length).each(routes.length ? routes : ['none'])('real route %s', (fileName) => {
  test("with the ride's watts it takes as long as it did on the road", async () => {
    const f = new Blob([readFileSync(new URL(fileName, folder))]),
      c = await openIndex(f),
      extracts = async (k: string) => (await takeOut(f, c, k)).buffer as ArrayBuffer;
    const r = mountRoute(
      JSON.parse(new TextDecoder().decode(await extracts('route.json'))) as Meta,
      new Float32Array(await extracts('centerline.f32')),
      new Float32Array(await extracts('real.f32')),
    );
    const { dragArea, limit } = calibrate(r, 84),
      t = durationText(r, actualWatts(r), { mass: 84, dragArea });
    console.info(`cda ${dragArea.toFixed(3)}, ${(t / 60).toFixed(1)} min`);
    const meta = r.real![r.real!.length - 2]!; // on a mountain pass weight rules, not air: with today's, a mountain route from a past year comes out 5 % slower and the adjustment hits the limit
    if (r.climbGain / r.extent > 0.04) expect(Math.abs(t / meta - 1)).toBeLessThan(0.06);
    else {
      expect(limit).toBe(false);
      expect(Math.abs(t - meta)).toBeLessThan(60);
    }
  });
  test('a whole lap fast-forwarded in ERG, with the simulated trainer', async () => {
    const f = new Blob([readFileSync(new URL(fileName, folder))]),
      c = await openIndex(f),
      extracts = async (k: string) => (await takeOut(f, c, k)).buffer as ArrayBuffer;
    const r = mountRoute(
      JSON.parse(new TextDecoder().decode(await extracts('route.json'))) as Meta,
      new Float32Array(await extracts('centerline.f32')),
      new Float32Array(await extracts('real.f32')),
    );
    let t = 0;
    const trainerLabel = new Simulated(() => t),
      s = new Session(trainerLabel, () => t),
      a = { weight: 71, bike: 9, minimum: 90, adjustment: 0, ftp: 220, maxHeartRate: 185 };
    await s.connect();
    const x = new Journey(r, s, { kind: 'erg', intensity: 100 }, a, 0, () => t),
      planes = new Set<number>();
    let worst = 0;
    while (x.state !== 'ended' && t < 3 * 3600e3) {
      for (let k = 0; k < 30; k++) x.onFrame(1 / 30);
      t += 1000;
      await s.tick();
      await x.tick({ watts: s.data.watts ?? null, rpm: s.data.rpm ?? null, ppm: null });
      if (s.confirmed?.kind === 'watts') planes.add(s.confirmed.value);
      worst = Math.max(worst, x.kmh);
    }
    console.info(
      `lap in ${(x.seconds / 60).toFixed(1)} min, top speed ${worst.toFixed(0)} km/h, ${trainerLabel.sentCommands.length} commands`,
    );
    expect(x.state).toBe('ended');
    expect(x.done).toBeCloseTo(r.extent, 1);
    for (const q of sentSegments(r, 100, a)) expect(planes).toContain(q.watts);
    expect(Math.abs(x.seconds - r.real![r.real!.length - 2]!) / 60).toBeLessThan(8);
    const keyNames = trainerLabel.sentCommands.map((o) => o.join());
    expect(keyNames.filter((k, i) => k !== keyNames[i - 1]).length).toBeLessThan(400);
    expect(trainerLabel.sentCommands.length).toBeLessThan(x.seconds); // repeats every 2 s, not every second
  }, 30_000);
});
