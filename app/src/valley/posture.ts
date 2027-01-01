import type { Pose } from './cyclist';

export type Effort = { kmh: number; watts: number; rpm: number; /** % */ gradient: number; ftp: number };
/** How a road rider gets out of the wind. Up to 34 km/h, on the hoods; from there to 40 the elbows bend and the chest comes down;
 *  at 40, hands to the drops with a flat back; and with nothing left to pedal, from 50 on, a tuck with the cranks level, always sitting on the saddle.
 *  Every change has its margin back and a minimum of seconds, so that a speed around the limit doesn't move the rider up and down. */
export const SPEEDS = { bends: 34, drops: 40, backUp: 36.5, tuck: 50, untuck: 45 };
export class Crouch {
  private drops = false;
  private tuck = false;
  private since = Infinity;
  private coasts = 0;
  release(): void {
    this.drops = this.tuck = false;
    this.since = Infinity;
    this.coasts = 0;
  }
  /** `hard`: pushing over the threshold, which also lowers the chest. `aero`: 0 on the hoods, 0.5 low on the hoods, 1 on the drops. */
  watch(kmh: number, pedals: boolean, dt: number, hard = false): { aero: number; tuck: number } {
    this.since += dt;
    this.coasts = pedals ? 0 : this.coasts + dt;
    if (this.since > 5 && (this.drops ? kmh < SPEEDS.backUp : kmh >= SPEEDS.drops)) {
      this.drops = !this.drops;
      this.since = 0;
    }
    this.tuck = this.drops && this.coasts > 1.2 && kmh >= (this.tuck ? SPEEDS.untuck : SPEEDS.tuck);
    const bends = Math.min(1, Math.max(0, (kmh - SPEEDS.bends) / (SPEEDS.drops - 1 - SPEEDS.bends)));
    return { aero: this.drops ? 1 : 0.5 * Math.max(bends, hard && kmh >= 28 ? 1 : 0), tuck: this.tuck ? 1 : 0 };
  }
}
/** When to stand up and when to sit down. With different margins to get in and out, and a minimum number of seconds: each watt spike can't move the rider up and down. */
export class Posture {
  private w = 0;
  private clock = 0;
  private start = -Infinity;
  private rest = -Infinity;
  private waiting = 0;
  private foot = false;
  private crouch = new Crouch();
  private pushes = false;
  /** On pause everything is forgotten: on resuming it may be at another kilometer. */
  release(): Pose {
    this.w = this.waiting = 0;
    this.foot = this.pushes = false;
    this.rest = -Infinity;
    this.crouch.release();
    return { foot: 0, aero: 0, tuck: 0 };
  }
  watch(e: Effort, dt: number): Pose {
    this.clock += dt;
    this.w += ((Number.isFinite(e.watts) ? e.watts : 0) - this.w) * (1 - Math.exp(-dt / 2));
    const x = this.w / Math.max(80, e.ftp),
      t = this.clock,
      pedals = e.rpm > 30;
    const hard = (k: number) => pedals && e.rpm < 100 && e.kmh > 5 && ((e.gradient >= 5 * k && x >= 0.9 * k) || x >= 1.4 * k);
    if (this.foot) {
      const carries = t - this.start;
      if (!pedals || carries > 25 || (carries > 8 && !hard(0.8))) {
        this.foot = false;
        this.rest = t;
      }
    } // nobody can stand for the whole climb
    else {
      this.waiting = hard(1) ? this.waiting + dt : 0;
      if (this.waiting > 2 && t - this.rest > 20) {
        this.foot = true;
        this.start = t;
        this.waiting = 0;
      }
    }
    this.pushes = x >= (this.pushes ? 1 : 1.12);
    const low = this.crouch.watch(e.kmh, pedals, dt, this.pushes);
    return this.foot ? { foot: 1, aero: 0, tuck: 0 } : { foot: 0, ...low };
  }
}
/** When to raise the fist: on topping out one of the route's climbs while pedaling, and on leaving the ghost behind. Once each. */
export class Achievements {
  private remains = 0;
  private before: number | null = null;
  private ahead: number | null = null;
  private finishedOnes = new Set<number>();
  constructor(private summits: readonly number[]) {}
  /** After a jump or on starting again there's nothing to celebrate. */
  release(): void {
    this.remains = 0;
    this.before = this.ahead = null;
  }
  /** `ghost`: meters the other one is ahead by, or null. Returns whether the fist is raised. */
  watch(m: number, kmh: number, ghost: number | null, dt: number): boolean {
    const jump = this.before === null || Math.abs(m - this.before) > 30;
    this.remains = Math.max(0, this.remains - dt);
    if (!jump && kmh > 6)
      for (const c of this.summits)
        if (this.before! < c && m >= c && !this.finishedOnes.has(c)) {
          this.finishedOnes.add(c);
          this.remains = 2.6;
        }
    if (jump) this.ahead = null;
    if (ghost === null) this.ahead = null;
    else if (ghost > 15) this.ahead = 1;
    else if (ghost < -4 && this.ahead === 1) {
      this.ahead = 0;
      if (kmh > 6) this.remains = 2.6;
    }
    this.before = m;
    return this.remains > 0;
  }
}
/** Lean in the bend, in radians. Positive, to the right. `spin`: radians per meter. */
export const tilt = (kmh: number, spin: number): number => Math.max(-0.32, Math.min(0.32, Math.atan(((kmh / 3.6) ** 2 * spin) / 9.81)));
