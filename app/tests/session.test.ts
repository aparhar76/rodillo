import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLang } from '../src/i18n';
import { Session } from '../src/trainer/trainer';
import { Simulated } from '../src/trainer/simulated';

let t = 0,
  r: Simulated,
  s: Session;
const idle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) {
    t += 1000;
    await s.tick();
    await idle();
  }
};
beforeEach(() => {
  t = 0;
  r = new Simulated(() => t);
  s = new Session(r, () => t);
});
afterEach(() => setLang('en'));
const sentWatts = () => r.sentCommands.filter((o) => o[0] === 5).map((o) => o[1]! | (o[2]! << 8));

test('on connecting it requests control and starts, in that order', async () => {
  await s.connect();
  expect(r.sentCommands.map((o) => o[0])).toEqual([0x00, 0x07]);
  expect(s.state).toBe('ready');
});
test('from 100 to 200 W it rises by at most 10 W per second', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  r.sentCommands.length = 0;
  await s.send({ kind: 'watts', value: 200 });
  await ticks(10);
  expect(sentWatts()).toEqual([110, 120, 130, 140, 150, 160, 170, 180, 190, 200]);
  expect(s.confirmed).toEqual({ kind: 'watts', value: 200 });
});
test('it never asks for more than the trainer can hold', async () => {
  r.maxWatts = 250;
  await s.connect();
  await s.send({ kind: 'watts', value: 400 });
  await ticks(40);
  expect(Math.max(...sentWatts())).toBe(250);
  expect(s.confirmed).toEqual({ kind: 'watts', value: 250 });
});
test('riding, the slope climbs a point per second', async () => {
  await s.connect();
  await s.send({ kind: 'gradient', value: 0 }, 10);
  await s.send({ kind: 'gradient', value: 8 }, 10);
  await ticks(4);
  expect(s.confirmed!.value).toBeGreaterThanOrEqual(4);
  await ticks(6);
  expect(s.confirmed!.value).toBe(8);
});
test('the first target does not arrive all at once either', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 200 });
  expect(sentWatts()).toEqual([100]);
});
test('a rejected command is neither taken as done nor repeated', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  r.refuse = true;
  expect(await s.send({ kind: 'watts', value: 150 })).toBe(false);
  expect(s.confirmed!.value).toBe(100);
  expect(s.notice).toBe('The trainer did not accept the command');
  const n = r.sentCommands.length;
  await ticks(3);
  expect(r.sentCommands.length).toBe(n);
});
test('if it does not answer it says so, and once it answers again the ramp finishes', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  r.hush = true;
  expect(await s.send({ kind: 'watts', value: 120 })).toBe(false);
  expect(s.notice).toBe('The trainer is not responding');
  r.hush = false;
  await ticks(3);
  expect(s.confirmed!.value).toBe(120);
  expect(s.notice).toBe('');
});
test('after a dropout at 200 W it comes back from 100 on a ramp', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 200 });
  await ticks(12);
  r.fall();
  expect(s.state).toBe('fallen');
  expect(s.confirmed).toBeNull();
  r.sentCommands.length = 0;
  await ticks(3);
  expect(s.state).toBe('ready');
  expect(sentWatts()[0]).toBe(100);
  await ticks(12);
  expect(s.confirmed!.value).toBe(200);
});
test('if the trainer stays off it retries every 2 s', async () => {
  await s.connect();
  r.fall();
  r.absent = true;
  r.tries = 0;
  await ticks(10);
  expect(r.tries).toBe(5);
  expect(s.state).toBe('fallen');
});
test('with no trainer nearby it explains what to do', async () => {
  r.absent = true;
  await s.connect();
  expect(s.state).toBe('error');
  expect(s.notice).toBe("Can't find the trainer. Pedal to wake it up and close any other training app");
});
test('the slope is sent as is and the CSV records every second', async () => {
  await s.connect();
  expect(await s.send({ kind: 'gradient', value: 6 })).toBe(true);
  await ticks(2);
  const rows = s.exportTo().trim().split('\n');
  expect(rows[0]).toBe('t,state,command,value,watts,rpm,kmh,ppm');
  expect(rows).toHaveLength(3);
  expect(rows[1]).toContain('ready,gradient,6,');
});

test('a slow retry does not stop the seconds', async () => {
  await s.connect();
  r.fall();
  r.hang = true;
  await ticks(5);
  expect(s.exportTo().trim().split('\n')).toHaveLength(6);
  expect(s.state).toBe('fallen');
});
test('if the trainer rejects the start but grants control, it carries on', async () => {
  r.rejectCommand = 0x07;
  await s.connect();
  expect(s.state).toBe('ready');
  expect(s.detail).toContain('0x07');
});
test('if it denies control it says so with its code', async () => {
  r.rejectCommand = 0x00;
  await s.connect();
  expect(s.state).toBe('error');
  expect(s.notice).toBe("The trainer won't hand over control. Close any other app connected to it");
  expect(s.detail).toContain('code 4');
});
test('distinguishes Bluetooth off, search cancelled and trainer absent', async () => {
  const withIt = async (m: string) => {
    r.failure = m;
    await s.connect();
    return s.notice;
  };
  expect(await withIt('BLE permission denied')).toBe('Bluetooth is off or not allowed. Check it in Settings');
  expect(await withIt('requestDevice cancelled.')).toBe('Search cancelled. Tap Connect to try again');
  expect(await withIt('Connection timeout')).toBe("Can't find the trainer. Pedal to wake it up and close any other training app");
  expect(s.detail).toBe('Connection timeout');
});
test('if information stops arriving for 5 s, the data is cleared', async () => {
  await s.connect();
  await ticks(2);
  expect(s.data.watts).toBeDefined();
  r.muted = true;
  await ticks(6);
  expect(s.data).toEqual({});
});
test('if closed while reconnecting, it does not end up connected again', async () => {
  let open = () => {};
  await s.connect();
  r.fall();
  r.connect = () =>
    new Promise<void>((ok) => {
      open = ok;
    });
  await ticks(3);
  await s.closeUp();
  open();
  await idle();
  expect(s.state).toBe('free');
});
test('after a dropout the slope comes back gradually, and a normal change stays immediate', async () => {
  await s.connect();
  await s.send({ kind: 'gradient', value: 6 });
  r.fall();
  await ticks(3);
  expect(s.state).toBe('ready');
  const steps = [s.confirmed!.value];
  for (let i = 0; i < 7; i++) {
    await ticks(1);
    steps.push(s.confirmed!.value);
  }
  expect(steps).toEqual([0, 1, 2, 3, 4, 5, 6, 6]);
  await s.send({ kind: 'gradient', value: 3 });
  expect(s.confirmed!.value).toBe(3);
});

/** Another device was setting the trainer to 97 W every 32 s and the app, which didn't repeat its order, was left there. */
test('if another device changes the target, the trainer goes back at once and the second time it warns', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  await ticks(3);
  expect(s.intruder).toBe(false);
  r.foreign(97);
  await idle();
  expect(r.meta).toBe(100);
  expect(s.foreignCommands).toEqual([{ t: 3, kind: 'watts', value: 97 }]);
  expect(s.intruder).toBe(false);
  await ticks(32);
  r.foreign(97);
  await idle();
  expect(r.meta).toBe(100);
  expect(s.intruder).toBe(true);
  await ticks(12);
  expect(s.intruder).toBe(false);
});
test('on real slope it is corrected too', async () => {
  await s.connect();
  await s.send({ kind: 'gradient', value: 4 });
  await ticks(1);
  r.foreign(97);
  await idle();
  const u = r.sentCommands.at(-1)!;
  expect([u[0], u[3]! | (u[4]! << 8)]).toEqual([0x11, 400]);
});
test('with no status notifications, the command is repeated every 2 s', async () => {
  r.stateless = true;
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  await ticks(3);
  r.foreign(97);
  expect(r.meta).toBe(97);
  await ticks(2);
  expect(r.meta).toBe(100);
  expect(s.foreignCommands).toEqual([]);
});
test("own commands, ramp included, never count as others'", async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 200 });
  await ticks(20);
  await s.send({ kind: 'gradient', value: 3 });
  await ticks(5);
  await s.send({ kind: 'watts', value: 120 });
  await ticks(8);
  expect(s.foreignCommands).toEqual([]);
});
test('if it loses control, it requests it again and repeats', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  await ticks(1);
  r.sentCommands.length = 0;
  r.removeControl();
  await idle();
  expect(r.sentCommands.map((o) => o[0])).toEqual([0, 5]);
});

/** A trainer that responds with a delay and notifies afterwards, like the real one. Comes out of a trainer review. */
class Slow extends Simulated {
  noControl = false;
  tail: (() => void)[] = [];
  hold = false;
  override async transmit(o: Uint8Array) {
    if (this.hold) await new Promise<void>((ok) => this.tail.push(ok));
    if (this.noControl && o[0] !== 0x00) {
      this.sentCommands.push(o);
      return { command: o[0]!, ok: false, sourceCode: 5 };
    }
    if (o[0] === 0x00) this.noControl = false;
    return super.transmit(o);
  }
  release() {
    const c = this.tail;
    this.tail = [];
    c.forEach((f) => f());
  }
}
const slow = async () => {
  const q = new Slow(() => t);
  r = q;
  s = new Session(q, () => t);
  await s.connect();
  return q;
};
test('without control, a new command recovers it at once: a pause does not leave the trainer stiff', async () => {
  const q = await slow();
  await s.send({ kind: 'watts', value: 200 }, 0);
  q.noControl = true;
  await s.send({ kind: 'gradient', value: 0 });
  expect(s.confirmed).toEqual({ kind: 'gradient', value: 0 });
  expect(q.meta).toBe(110);
});
test('without control halfway up a ramp, the ramp continues', async () => {
  const q = await slow();
  await s.send({ kind: 'watts', value: 100 });
  await s.send({ kind: 'watts', value: 200 });
  await ticks(3);
  q.noControl = true;
  await ticks(9);
  expect(s.confirmed!.value).toBe(200);
});
test('if control is lost with a command in flight, it does not forget to request it', async () => {
  const q = await slow();
  await s.send({ kind: 'watts', value: 100 });
  q.hold = true;
  const p = s.send({ kind: 'watts', value: 105 });
  await idle();
  q.removeControl();
  q.noControl = true;
  q.hold = false;
  q.release();
  await p;
  await ticks(2);
  expect(s.confirmed!.value).toBe(105);
  expect(q.noControl).toBe(false);
});
test('on regaining control the old command never goes out after the new one', async () => {
  const q = await slow();
  await s.send({ kind: 'watts', value: 200 }, 0);
  await ticks(1);
  q.sentCommands.length = 0;
  q.hold = true;
  q.removeControl();
  await idle();
  const p = s.send({ kind: 'gradient', value: 0 });
  await idle();
  for (let i = 0; i < 6; i++) {
    q.release();
    await idle();
  }
  q.hold = false;
  await p;
  await idle();
  const o = q.sentCommands.map((x) => x[0]);
  expect(o.at(-1)).toBe(0x11);
  expect(o.lastIndexOf(0x05)).toBeLessThan(o.indexOf(0x11) === -1 ? 0 : o.indexOf(0x11));
  expect(q.meta).toBe(110);
});
test('against a device that answers everything there is no tug-of-war, and the ramp advances', async () => {
  const q = await slow();
  await s.send({ kind: 'watts', value: 100 });
  const normal = q.transmit.bind(q);
  q.transmit = async (o) => {
    const x = await normal(o);
    if (o[0] === 0x05) queueMicrotask(() => q.foreign(97));
    return x;
  };
  await s.send({ kind: 'watts', value: 200 });
  q.sentCommands.length = 0;
  await ticks(12);
  expect(s.confirmed!.value).toBe(200);
  expect(q.sentCommands.length).toBeLessThan(30);
  expect(s.intruder).toBe(true);
});
test("a sharp drop is clipped and not taken as someone else's", async () => {
  await s.connect();
  await s.send({ kind: 'gradient', value: -12 });
  await ticks(6);
  expect(s.foreignCommands).toEqual([]);
  expect(r.sentCommands.length).toBeLessThan(8);
});
test("an echo rounded by the trainer is not someone else's either", async () => {
  await s.connect();
  await s.send({ kind: 'gradient', value: 3.04 });
  r.warns({ kind: 'gradient', value: 3 });
  await s.send({ kind: 'watts', value: 100 });
  r.warns({ kind: 'watts', value: 101 });
  expect(s.foreignCommands).toEqual([]);
});
test('if it rejects the repeat it says so, and clears it once accepted again', async () => {
  r.stateless = true;
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  r.refuse = true;
  await ticks(3);
  expect(s.notice).toBe('');
  await ticks(2);
  expect(s.notice).toBe('The trainer did not accept the command');
  r.refuse = false;
  await ticks(3);
  expect(s.notice).toBe('');
});
test('losing control is recorded and counts as an intruder', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  await ticks(1);
  r.removeControl();
  await ticks(5);
  r.removeControl();
  await idle();
  expect(s.foreignCommands.map((a) => a.kind)).toEqual(['control', 'control']);
  expect(s.intruder).toBe(true);
});
test('on a slope one command goes out per second, even if the heartbeat and the new goal coincide', async () => {
  await s.connect();
  await s.send({ kind: 'gradient', value: 0 }, 10);
  await ticks(3);
  r.sentCommands.length = 0;
  for (let i = 1; i <= 20; i++) {
    t += 1000;
    const heartbeat = s.tick();
    void s.send({ kind: 'gradient', value: i * 0.4 }, 10);
    await heartbeat;
    await idle();
  }
  expect(r.sentCommands.filter((o) => o[0] === 0x11).length).toBeLessThanOrEqual(20);
  await ticks(6);
  expect(s.confirmed!.value).toBeCloseTo(8, 1);
  t += 1000;
  void s.tick();
  void s.send({ kind: 'gradient', value: 0 });
  await idle();
  await ticks(1);
  expect(s.confirmed!.value).toBe(0); // release always goes out
});
test('the notice is an id: its text follows the language and it still clears', async () => {
  await s.connect();
  await s.send({ kind: 'watts', value: 100 });
  r.hush = true;
  await s.send({ kind: 'watts', value: 120 });
  expect(s.noticeId).toBe('silence');
  setLang('es');
  expect(s.notice).toBe('El rodillo no contesta');
  r.hush = false;
  await ticks(3);
  expect(s.notice).toBe('');
});
