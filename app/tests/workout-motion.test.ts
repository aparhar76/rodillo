import { expect, test } from 'vitest';
import type { Workout } from '../src/workout/workout';
import { SavedState, resume, unclosed } from '../src/workout/saved';
import { CAP, type Settings, type Mode } from '../src/workout/target';
import { Journey } from '../src/workout/journey';
import { Session } from '../src/trainer/trainer';
import { Simulated } from '../src/trainer/simulated';
import { route } from './madeUp';

const A: Settings = { weight: 75, bike: 9, minimum: 90, adjustment: 0, ftp: 200, maxHeartRate: 190 },
  fixed = (duration: number, v: number | null) => ({ duration, from: v, to: v });
let t = 0,
  r: Simulated,
  s: Session,
  x: Journey;
const idle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const seg = async (n = 1, until: () => boolean = () => false) => {
  for (let i = 0; i < n && !until(); i++) {
    for (let k = 0; k < 10; k++) x.onFrame(0.1);
    t += 1000;
    await s.tick();
    await idle();
    const { watts = null, rpm = null } = s.data;
    await x.tick({ watts, rpm, ppm: 140 });
    await idle();
  }
};
const mode = (steps: Workout['steps'], intensity = 100): Mode => ({
  kind: 'workout',
  intensity,
  scale: 100,
  workout: { id: 'x', name: 'Test', steps },
});
const mount = async (m: Mode, start = 0, rt = route()) => {
  t = 0;
  r = new Simulated(() => t);
  s = new Session(r, () => t);
  await s.connect();
  x = new Journey(rt, s, m, A, start, () => t);
};
const underway = () => seg(10, () => x.state === 'rolling');

test('each block lasts as long as it says, and the change takes effect within three seconds', async () => {
  await mount(mode([fixed(60, 0.6), fixed(30, 1.25), fixed(30, 0.5)]));
  await underway();
  const t0 = x.tWorkout;
  await seg(59 - t0);
  expect(s.confirmed!.value).toBe(120);
  await seg(5);
  expect(s.confirmed!.value).toBe(250);
  expect(x.step!.i).toBe(1);
  await seg(30);
  expect(x.step!.i).toBe(2);
  expect(s.confirmed!.value).toBe(100);
});
test('a ramp rises gradually and the target gets logged', async () => {
  await mount(mode([{ duration: 100, from: 0.5, to: 1 }, fixed(100, 1)]));
  await underway();
  await seg(50);
  expect(s.confirmed!.value).toBeGreaterThan(145);
  expect(s.confirmed!.value).toBeLessThan(155);
  expect(x.samples.at(-1)!.obj).toBe(x.target);
});
test('a pause uses up no block time, and neither does free riding', async () => {
  await mount(mode([fixed(300, 1), fixed(60, 0.5)]));
  await underway();
  await seg(20);
  const q = x.tWorkout;
  x.pauseNow('button');
  await seg(60);
  expect(x.tWorkout).toBe(q);
  x.resumeRide();
  await seg(4);
  const e = x.mode;
  x.mode = { kind: 'gradient', scale: 100 };
  const a = x.tWorkout;
  await seg(30);
  expect(x.tWorkout).toBe(a);
  expect(x.target).toBeNull();
  x.mode = e;
  await seg(15);
  expect(s.confirmed).toEqual({ kind: 'watts', value: 200 });
});
test('skipping a block jumps to the start of the next one, and after the last one the ride is free', async () => {
  await mount(mode([fixed(300, 1), fixed(60, 0.5)]));
  await underway();
  await seg(5);
  x.skipBlock();
  expect(x.tWorkout).toBe(300);
  expect(x.step!.i).toBe(1);
  x.skipBlock();
  expect(x.step).toBeNull();
  expect(x.surfaceFinish).toBe(true);
  x.skipBlock();
  await seg(3);
  expect(x.state).toBe('rolling');
  expect(s.confirmed!.kind).toBe('gradient');
});
test('going back returns to a skipped block where it was left, and to a finished one from its start', async () => {
  await mount(mode([fixed(300, 1), fixed(5, 0.5), fixed(60, 0.8)]));
  await underway();
  expect(x.canGoBack).toBe(false);
  x.previousBlock();
  await seg(5);
  const left = x.tWorkout;
  x.skipBlock();
  expect(x.canGoBack).toBe(true);
  await seg(2);
  x.previousBlock();
  expect(x.tWorkout).toBe(left);
  x.skipBlock();
  await seg(8);
  expect(x.step!.i).toBe(2);
  x.previousBlock();
  expect(x.tWorkout).toBe(300);
  x.skipBlock();
  x.skipBlock();
  expect(x.surfaceFinish).toBe(true);
  x.previousBlock();
  expect(x.step!.i).toBe(2);
});
test('a block with no target runs on real slope and then the watts come back', async () => {
  await mount(mode([fixed(20, 0.8), fixed(20, null), fixed(60, 0.8)]));
  await underway();
  await seg(25);
  expect(s.confirmed!.kind).toBe('gradient');
  expect(x.target).toBeNull();
  await seg(25);
  expect(s.confirmed).toEqual({ kind: 'watts', value: 160 });
});
test('if the route runs out, it goes back to the start and the workout carries on without pausing', async () => {
  await mount(mode([fixed(400, 1), fixed(5, 0.5)]), 900);
  await underway();
  await seg(120, () => x.laps === 1);
  expect(x.laps).toBe(1);
  expect(x.state).toBe('rolling');
  expect(x.m).toBeLessThan(30);
  expect(x.jumpList.at(-1)).toMatchObject({ from: 1000, to: 0 });
  expect(x.kmh).toBeGreaterThan(5);
  const h = x.done,
    q = x.tWorkout;
  await seg(5);
  expect(x.done).toBeGreaterThan(h);
  expect(x.tWorkout).toBeCloseTo(q + 5);
});
test('once the workout is over, the end of the route finishes the session', async () => {
  await mount(mode([fixed(10, 1)]), 800);
  await underway();
  await seg(400, () => x.state === 'ended');
  expect(x.state).toBe('ended');
  expect(x.laps).toBe(0);
});
test('a cool-down requested by hand overrides the workout', async () => {
  await mount(mode([fixed(600, 1.2)]));
  await underway();
  await seg(10);
  const q = x.tWorkout;
  x.coolDown();
  await seg(200);
  expect(x.tWorkout).toBe(q);
  expect(s.confirmed!.value).toBeLessThan(200);
});
test('700 W reach the trainer in a workout; in the other modes, 400', async () => {
  await mount(mode([fixed(60, 9)]));
  await underway();
  await seg(14);
  const w = r.sentCommands.filter((o) => o[0] === 5).map((o) => o[1]! | (o[2]! << 8));
  expect(Math.max(...w)).toBe(700);
  await mount({ kind: 'fixed', watts: 900 });
  expect(x.target).toBe(CAP.watts);
  expect(CAP.watts).toBe(400);
});
test('with cadence collapsed it also eases off during an interval', async () => {
  await mount(mode([fixed(300, 1.5)]));
  await underway();
  await seg(10);
  const l = r.heartbeat.bind(r);
  r.heartbeat = () => {
    l();
    (r as unknown as { receive(d: object): void }).receive({ rpm: 40 });
  };
  await seg(5);
  expect(x.isProtected).toBe(true);
  expect(s.confirmed!.value).toBe(180);
});
test('a workout with no blocks is rejected at start', async () => {
  await expect(mount(mode([]))).rejects.toThrow('has no blocks');
});
test('resuming an interrupted session continues at the same second of the same block', async () => {
  const m = new Map<string, string>(),
    a = {
      save: async (n: string, q: string) => void m.set(n, q),
      read: async (n: string) => m.get(n)!,
      names: async () => [...m.keys()],
      share: async () => {},
    };
  await mount(mode([fixed(20, 1), fixed(300, 0.8)]));
  await underway();
  await seg(40);
  await new SavedState(a, { id: 'abc123', name: 'P' }, A, () => 0).save(x);
  const g = (await unclosed(a))!,
    y = resume(g, route(), s, () => t);
  expect(y.tWorkout).toBeCloseTo(x.tWorkout);
  expect(y.step!.i).toBe(1);
  expect(y.mode).toEqual(x.mode);
});
test('free riding with intervals still pending, the end of the route does not finish the session either', async () => {
  await mount(mode([fixed(3000, 1)]), 900);
  await underway();
  await seg(3);
  x.other = x.mode;
  x.mode = { kind: 'gradient', scale: 100 };
  await seg(200, () => x.laps === 1);
  expect(x.laps).toBe(1);
  expect(x.state).toBe('rolling');
});
test('after a pause in the middle of a ramp it gets there in about 10 s', async () => {
  await mount(mode([{ duration: 600, from: 1.8, to: 2.2 }]));
  await underway();
  await seg(200);
  x.pauseNow('button');
  await seg(5);
  x.resumeRide();
  await seg(8, () => x.state === 'rolling');
  await seg(12);
  expect(Math.abs(s.confirmed!.value - x.target!)).toBeLessThan(5);
});
