import { expect, test } from 'vitest';
import { Crouch, tilt, Posture, type Effort } from '../src/valley/posture';
import type { Pose } from '../src/valley/cyclist';
import { force } from '../src/valley/wind';

const base: Effort = { kmh: 26, watts: 150, rpm: 85, gradient: 1, ftp: 212 },
  runOn = (p: Posture, s: number, e: Partial<Effort>) => {
    let u: Pose = { foot: 0, aero: 0 },
      changeSet = 0,
      before = -1;
    for (let i = 0; i < s * 10; i++) {
      u = p.watch({ ...base, ...e }, 0.1);
      if (before >= 0 && u.foot !== before) changeSet++;
      before = u.foot;
    }
    return { ...u, changeSet };
  };
test('riding normally the rider stays seated', () => {
  expect(runOn(new Posture(), 300, {})).toEqual({ foot: 0, aero: 0, tuck: 0, changeSet: 0 });
});
test('on a hard slope the rider stands up, and stays standing no more than 25 s', () => {
  const p = new Posture(),
    duration = { gradient: 8, watts: 260, kmh: 13, rpm: 65 };
  expect(runOn(p, 10, duration).foot).toBe(1);
  expect(runOn(p, 20, duration).foot).toBe(0);
  expect(runOn(p, 25, duration).foot).toBe(1);
});
test('a watt spike does not make the rider stand, a surge does, for at least 8 s', () => {
  const p = new Posture();
  runOn(p, 20, {});
  expect(runOn(p, 1, { watts: 500 }).foot).toBe(0);
  runOn(p, 10, {});
  expect(runOn(p, 6, { watts: 420 }).foot).toBe(1);
  expect(runOn(p, 1, {}).foot).toBe(1);
  expect(runOn(p, 12, {}).foot).toBe(0);
});
test('with jittery watts the rider does not keep bobbing up and down', () => {
  const p = new Posture();
  let n = 0,
    before = 0;
  for (let i = 0; i < 6000; i++) {
    const u = p.watch({ ...base, gradient: 6, kmh: 14, watts: 190 + 60 * Math.sin(i / 7) }, 0.1);
    if (u.foot !== before) n++;
    before = u.foot;
  }
  expect(n).toBeLessThan(32);
});
test('the faster, the lower: on the hoods, forearms level on the way to 40 and hands on the drops from there', () => {
  const at = (kmh: number) => runOn(new Posture(), 8, { kmh }).aero;
  expect(at(33)).toBe(0);
  expect(at(36)).toBeGreaterThan(0.1);
  expect(at(36)).toBeLessThan(at(38));
  expect(at(39.5)).toBe(0.5);
  expect(at(40.5)).toBe(1);
  expect(at(70)).toBe(1);
});
test('the hands stay on the drops down to 36 km/h, and around 40 they do not come and go', () => {
  const p = new Posture();
  expect(runOn(p, 6, { kmh: 42 }).aero).toBe(1);
  expect(runOn(p, 20, { kmh: 37.5 }).aero).toBe(1);
  expect(runOn(p, 1, { kmh: 36 }).aero).toBeLessThan(0.5);
  let changes = 0,
    before = 0;
  for (let i = 0; i < 3000; i++) {
    const u = p.watch({ ...base, kmh: 40 + 2 * Math.sin(i / 9) + 1.5 * Math.sin(i / 31) }, 0.1).aero === 1 ? 1 : 0;
    if (u !== before) changes++;
    before = u;
  }
  expect(changes).toBe(1);
  // Not even crossing both limits every few seconds: each change lasts five at least.
  for (let i = 0; i < 600; i++) {
    const u = p.watch({ ...base, kmh: i % 20 < 10 ? 42 : 34 }, 0.1).aero === 1 ? 1 : 0;
    if (u !== before) changes++;
    before = u;
  }
  expect(changes).toBeLessThan(14);
});
test('pushing hard lowers the chest from 28 km/h, but only speed takes the hands down', () => {
  expect(runOn(new Posture(), 12, { kmh: 30, watts: 250 }).aero).toBe(0.5);
  expect(runOn(new Posture(), 12, { kmh: 25, watts: 250 }).aero).toBe(0);
});
test('very fast and without pedaling comes the tuck, and pedaling or slowing down ends it', () => {
  const p = new Posture(),
    down = { rpm: 0, watts: 0, gradient: -7 };
  expect(runOn(p, 6, { ...down, kmh: 48 })).toMatchObject({ aero: 1, tuck: 0, foot: 0 });
  expect(runOn(p, 3, { ...down, kmh: 55 })).toMatchObject({ aero: 1, tuck: 1 });
  expect(runOn(p, 3, { ...down, kmh: 47 }).tuck).toBe(1);
  expect(runOn(p, 1, { ...down, kmh: 44 })).toMatchObject({ aero: 1, tuck: 0 });
  runOn(p, 3, { ...down, kmh: 60 });
  expect(runOn(p, 0.2, { kmh: 60 })).toMatchObject({ aero: 1, tuck: 0 });
  expect(runOn(new Posture(), 1, { ...down, kmh: 60 }).tuck).toBe(0);
});
test('the ones on the road follow the same limits', () => {
  const at = (kmh: number, pedals: boolean) => {
    const c = new Crouch();
    let u = c.watch(kmh, pedals, 0.1);
    for (let i = 0; i < 60; i++) u = c.watch(kmh, pedals, 0.1);
    return u;
  };
  expect(at(30, true)).toEqual({ aero: 0, tuck: 0 });
  expect(at(45, true)).toEqual({ aero: 1, tuck: 0 });
  expect(at(58, false)).toEqual({ aero: 1, tuck: 1 });
});
test('leans into the curve, without overdoing it', () => {
  expect(tilt(30, 0)).toBe(0);
  expect(tilt(30, 0.02)).toBeCloseTo(0.14, 1);
  expect(tilt(30, -0.02)).toBeLessThan(0);
  expect(tilt(80, 0.1)).toBe(0.32);
});
test('wind appears from 34 km/h', () => {
  expect(force(30)).toBe(0);
  expect(force(43)).toBeCloseTo(0.5);
  expect(force(70)).toBe(1);
});
test('after a pause the rider starts seated, even after stopping while standing', () => {
  const p = new Posture();
  expect(runOn(p, 6, { gradient: 8, watts: 260, kmh: 13, rpm: 65 }).foot).toBe(1);
  expect(p.release()).toEqual({ foot: 0, aero: 0, tuck: 0 });
  expect(runOn(p, 10, { kmh: 6, watts: 60, rpm: 60 })).toEqual({ foot: 0, aero: 0, tuck: 0, changeSet: 0 });
});
