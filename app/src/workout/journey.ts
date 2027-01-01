import type { Foreign, Command, Session } from '../trainer/trainer';
import type { Readings } from '../trainer/sensors';
import { trainerGradient, type Route } from '../route/route';
import { stepAt, total } from './workout';
import { DURATION, phaseWatts, type Extras, type Phase } from './phases';
import { advanceBy, calibrate, type Body } from './physics';
import { commandAt, Protection, segmentAt, type Settings, type Mode } from './target';

export type JourneyState = 'awaiting' | 'count' | 'rolling' | 'pause' | 'ended';
export type Reason = 'button' | 'halt' | 'trainer' | 'background';
export type Sample = {
  t: number;
  m: number;
  done: number;
  w: number | null;
  obj: number | null;
  rpm: number | null;
  ppm: number | null;
  kmh: number;
};
export type Jump = { t: number; from: number; to: number };
/** A stop: at which second of moving time and how long it lasted. */
export type Stop = { t: number; duration: number };
export type PhaseState = { phase: Phase; tFase: number; calmTime: number; routeStart: number; extras: Extras };
export type Prior = {
  m: number;
  seconds: number;
  done: number;
  climbed: number;
  samples: Sample[];
  jumpList: Jump[];
  stops?: Stop[];
  phases?: PhaseState;
  foreignCommands?: Foreign[];
  other?: Mode | null;
  /** Workout seconds done. */ tWorkout?: number;
  /** Time of the last copy: whatever passed until resuming was a stop. */ written?: string;
};
const STARTUP = 2000,
  /** Seconds over which a block change is eased in: a 30 s interval cannot spend 10 getting there. */ BLOCK = 3,
  COUNT = 3000,
  STOPPED = 10_000,
  BRAKE = 1,
  RAMP = 10,
  GAP = 5000,
  FINAL_PART = 50;
type Data = Pick<Readings, 'watts' | 'rpm' | 'ppm'>;

/** Where the bike is, what the trainer is asked for and what gets recorded. No screen: fully testable with a fake clock. */
export class Journey {
  state: JourneyState = 'awaiting';
  reason: Reason | null = null;
  m: number;
  seconds = 0;
  done = 0;
  climbed = 0;
  readonly samples: Sample[] = [];
  readonly jumpList: Jump[] = [];
  readonly stops: Stop[] = [];
  readonly body: Body;
  readonly limit: boolean;
  phase: Phase;
  /** Moving seconds when warm-up ends: the ghost runs from there. */ routeStart = 0;
  /** Workout seconds done. Pauses, cool-down and free riding do not use them up. */ tWorkout = 0;
  /** Times the route has wrapped back to the start with the workout unfinished. */ laps = 0;
  /** While another point is loading it does not start, even if you pedal. */ held = false;
  private tFase = 0;
  private calmTime = 0;
  private v = 0;
  private w: number | null = null;
  private pedals = false;
  private start: number | null = null;
  private without: number | null = null;
  private finale = 0;
  private before: number;
  private sent = '';
  private stopped: number | null = null;
  private protection = new Protection();
  constructor(
    private r: Route,
    private s: Session,
    public mode: Mode,
    private a: Settings,
    start = 0,
    private clock: () => number = () => performance.now(),
    prior?: Prior,
    private extras: Extras = { warm: false, calm: false },
  ) {
    commandAt(r, 0, mode, a); // if the route is no good for this mode, better to find out now than while riding
    const { dragArea, limit } = calibrate(r, a.weight + a.bike);
    this.body = { mass: a.weight + a.bike, dragArea };
    this.limit = limit;
    this.sinceWhen = s.second;
    this.fromBefore = prior?.foreignCommands ?? [];
    this.other = prior?.other ?? null;
    this.alreadyGoing = Math.round(Math.max(prior?.seconds ?? 0, this.fromBefore.at(-1)?.t ?? 0));
    this.m = Math.min(r.extent, Math.max(0, start));
    this.before = clock();
    this.phase = extras.warm ? 'warm' : 'route';
    if (prior) {
      this.m = prior.m;
      this.seconds = prior.seconds;
      this.done = prior.done;
      this.climbed = prior.climbed;
      this.tWorkout = prior.tWorkout ?? 0;
      this.samples.push(...prior.samples);
      this.jumpList.push(...prior.jumpList);
      this.stops.push(...(prior.stops ?? []));
      this.state = 'pause';
      this.reason = 'button';
      this.phase = 'route';
      const f = prior.phases;
      if (f) {
        this.phase = f.phase;
        this.tFase = f.tFase;
        this.calmTime = f.calmTime;
        this.routeStart = f.routeStart;
        this.extras = f.extras;
      }
      if (prior.written) this.stopped = clock() - Math.max(0, Date.now() - Date.parse(prior.written));
    }
  }
  get kmh(): number {
    return this.v * 3.6;
  }
  /** Countdown seconds remaining. */
  get count(): number {
    return this.state === 'count' ? Math.max(1, Math.ceil((this.finale - this.clock()) / 1000)) : 0;
  }
  /** Motion between one second and the next, for whatever moves every frame. */
  get fineSeconds(): number {
    return this.seconds + (this.state === 'rolling' ? Math.min(1.2, Math.max(0, (this.clock() - this.before) / 1000)) : 0);
  }
  /** Commands from another device, to know later what happened. */
  get foreignCommands(): Foreign[] {
    return [
      ...this.fromBefore,
      ...this.s.foreignCommands.filter((a) => a.t >= this.sinceWhen).map((a) => ({ ...a, t: a.t - this.sinceWhen + this.alreadyGoing })),
    ];
  }
  private fromBefore: Foreign[] = [];
  private sinceWhen: number;
  /** On resume, counting carries on from where it was. */ private alreadyGoing = 0;
  /** The mode we came from when switching to free riding or back. */ other: Mode | null = null;
  get isProtected(): boolean {
    return this.protection.activeOne;
  }
  get phaseRemaining(): number {
    return this.phase === 'route' ? 0 : Math.max(0, DURATION - this.tFase);
  }
  get phases(): PhaseState {
    return { phase: this.phase, tFase: this.tFase, calmTime: this.calmTime, routeStart: this.routeStart, extras: this.extras };
  }
  /** What applies now. Warm-up and cool-down are always in watts, even in real slope mode. */
  private plan(): Command {
    const o = commandAt(this.r, this.m, this.mode, this.a, this.tWorkout);
    if (this.phase === 'route') return o;
    return {
      kind: 'watts',
      value: phaseWatts(
        this.phase,
        this.tFase,
        this.phase === 'calm' ? this.calmTime : o.kind === 'watts' ? o.value : Math.round(this.a.ftp * 0.6),
      ),
    };
  }
  /** Planned watts at this point, or null in real slope mode. */
  get target(): number | null {
    const o = this.plan();
    return o.kind === 'watts' ? o.value : null;
  }
  private get byWatts(): boolean {
    return this.mode.kind === 'workout' ? this.target !== null : this.mode.kind !== 'gradient' || this.phase !== 'route';
  }
  /** The current block. Null if there is no workout or it is all done. */
  get step(): ReturnType<typeof stepAt> {
    return this.mode.kind === 'workout' ? stepAt(this.mode.workout, this.tWorkout) : null;
  }
  /** Intervals remain, even if you are riding free for now. */
  private get gradient(): boolean {
    const q = [this.mode, this.other].find((k) => k?.kind === 'workout');
    return q?.kind === 'workout' && this.tWorkout < total(q.workout);
  }
  get surfaceFinish(): boolean {
    return this.mode.kind === 'workout' && !this.step;
  }
  /** Second at which watts mode was entered from something else: a pause or free riding. */ private enters = -Infinity;
  /** Where each skipped block was left, by the second it jumped to. */ private left = new Map<number, number>();
  skipBlock(): void {
    const p = this.step;
    if (!p) return;
    const to = Math.round((this.tWorkout + p.remaining) * 1000) / 1000;
    this.left.set(to, this.tWorkout);
    this.tWorkout = to;
  }
  /** There is a block behind to go back to: also right after skipping the last one. */
  get canGoBack(): boolean {
    return this.mode.kind === 'workout' && this.tWorkout > 0 && (this.step?.i ?? 1) > 0;
  }
  /** Back to the block before. One that was skipped resumes at the second it was left; one that was done starts over. */
  previousBlock(): void {
    if (this.mode.kind !== 'workout' || !this.canGoBack) return;
    const steps = this.mode.workout.steps,
      i = this.step?.i ?? steps.length,
      from = total({ steps: steps.slice(0, i - 1) }),
      until = Math.round((from + steps[i - 1]!.duration) * 1000) / 1000;
    this.tWorkout = this.left.get(until) ?? from;
    this.left.delete(until);
  }

  /** A descent where there was no pedaling on the road: ERG asks only for the minimum, and not pedaling means coasting, not stopping. */
  private get wheel(): boolean {
    return (
      this.phase === 'route' &&
      this.mode.kind === 'erg' &&
      !!this.r.segments?.length &&
      trainerGradient(this.r, this.m) < -1.5 &&
      (segmentAt(this.r.segments, this.m).current.watts * this.mode.intensity) / 100 < this.a.minimum
    );
  }

  /** Every frame: moves the bike. */
  onFrame(dt: number): void {
    if (this.state !== 'rolling') return;
    dt = Math.min(0.5, Math.max(0, dt)); // a stutter does not steal meters; a long absence is handled by `tick`
    if (this.m >= this.r.extent - 1e-6) {
      this.v = 0;
      return;
    } // cool-down at the finish: you pedal without advancing
    const p = trainerGradient(this.r, this.m);
    this.v = advanceBy(this.v, this.w ?? 0, p, this.body, dt);
    // In ERG the trainer knows nothing about hills: without pedaling, the bike stops within seconds instead of coasting for a minute.
    if (this.byWatts && !this.pedals && !this.wheel) this.v = Math.max(0, this.v - BRAKE * dt);
    const d = Math.min(this.v * dt, this.r.extent - this.m);
    this.m += d;
    this.done += d;
    this.climbed += Math.max(0, (p / 100) * d);
    if (this.m >= this.r.extent - 1e-6 && this.phase === 'route' && this.gradient) {
      this.jumpList.push({ t: Math.round(this.seconds), from: this.r.extent, to: 0 });
      this.m = 0;
      this.laps++;
      return;
    } // the set is not cut short: once more from the start
    if (this.m >= this.r.extent - 1e-6) {
      if (this.extras.calm || this.phase === 'calm') this.coolDown();
      else this.end();
    }
  }

  /** Once a second, after reading the sensors: changes state, sends commands and records. */
  async tick(l: Data): Promise<void> {
    const now = this.clock(),
      dt = now - this.before;
    this.before = now;
    if (this.state === 'ended') return this.send({ kind: 'gradient', value: 0 });
    const ready = this.s.state === 'ready';
    this.w = l.watts;
    this.pedals = (l.watts ?? 0) >= 20 || (l.rpm ?? 0) >= 30;
    this.start = this.pedals && ready && !this.held ? (this.start ?? now) : null;
    const startsUp = this.start !== null && now - this.start >= STARTUP;
    if (this.state === 'rolling' || this.state === 'count') {
      if (!ready) this.pauseNow('trainer');
      else if (this.state === 'rolling' && dt > GAP) this.pauseNow('background');
    }
    if (this.state === 'awaiting' && startsUp) this.rollOn();
    else if (this.state === 'pause' && this.reason !== 'button' && startsUp) this.resumeRide();
    else if (this.state === 'count' && now >= this.finale) this.rollOn();
    else if (this.state === 'rolling') {
      this.without = this.pedals || ((!this.byWatts || this.wheel) && this.v > 0.3) ? null : (this.without ?? now);
      if (this.without !== null && now - this.without >= STOPPED) this.pauseNow('halt');
    }
    if (this.state !== 'rolling') return this.send({ kind: 'gradient', value: 0 });
    this.seconds += dt / 1000;
    if (this.phase !== 'route' && (this.tFase += dt / 1000) >= DURATION && this.skipPhase())
      return this.send({ kind: 'gradient', value: 0 });
    if (this.phase === 'route' && this.mode.kind === 'workout')
      this.tWorkout = Math.min(total(this.mode.workout), this.tWorkout + dt / 1000);
    const plan = this.plan(),
      before = this.isProtected,
      o = this.protection.adjust(
        plan,
        l.rpm ?? (this.isProtected && (l.watts ?? 0) >= 50 ? 70 : null) /* no reading but there is force, so someone is pedaling */,
        now,
      );
    this.samples.push({
      t: Math.round(this.seconds),
      m: Math.round(this.m * 10) / 10,
      done: Math.round(this.done * 10) / 10,
      w: l.watts,
      obj: plan.kind === 'watts' ? plan.value : null,
      rpm: l.rpm,
      ppm: l.ppm,
      kmh: Math.round(this.kmh * 10) / 10,
    });
    const p = this.step,
      c = this.s.confirmed;
    if (c?.kind !== 'watts') this.enters = this.seconds;
    const missing = RAMP - (this.seconds - this.enters),
      ramp = p && p.step.from !== p.step.to; // on a ramp the goal moves every second: it eases in over whatever is left of those 10
    const relieves = this.isProtected && c?.kind === 'watts' && o.value < c.value;
    // Easing off happens at once: the trainer is locking up. In the phases the plan itself is already the ramp.
    return this.send(
      o,
      relieves
        ? 0
        : before || this.isProtected || this.phase !== 'route'
          ? undefined
          : ramp && missing > 1
            ? missing
            : ramp && p.goes > BLOCK
              ? undefined
              : p && c?.kind === 'watts'
                ? BLOCK
                : RAMP,
    );
  }
  /** One command per change, not one per second. No reply is awaited: a mute trainer cannot stop the seconds. */
  private send(o: Command, seconds?: number): void {
    const k = `${o.kind}${o.value}`;
    if (this.s.state !== 'ready' || k === this.sent) return;
    this.sent = k;
    void this.s.send(o, seconds);
  }
  private rollOn(): void {
    if (this.stopped !== null) {
      this.stops.push({ t: Math.round(this.seconds), duration: Math.round((this.clock() - this.stopped) / 1000) });
      this.stopped = null;
    }
    this.state = 'rolling';
    this.reason = null;
    this.without = null;
    this.protection.release();
  }
  pauseNow(m: Reason): void {
    if (this.state === 'ended' || this.state === 'awaiting' || this.state === 'pause') return;
    if (this.state === 'rolling') this.stopped = this.clock();
    this.state = 'pause';
    this.reason = m;
    this.v = 0;
    this.without = this.start = null;
  }
  /** The app is going to the background: release the trainer now, as there may not be another second. */
  markAbsent(): void {
    this.pauseNow('background');
    if (this.state !== 'awaiting') this.send({ kind: 'gradient', value: 0 });
  }
  resumeRide(): void {
    if (this.state !== 'pause' || this.held || this.s.state !== 'ready') return;
    this.state = 'count';
    this.finale = this.clock() + COUNT;
  }
  end(): void {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.reason = null;
    this.v = 0;
  }
  /** Takes the bike to another point, paused. What is skipped adds nothing; from there you can only continue with “Resume”. */
  skip(m: number): void {
    if (this.state !== 'pause' && this.state !== 'awaiting') return;
    const to = Math.min(this.r.extent - FINAL_PART, Math.max(0, Number.isFinite(m) ? m : this.m)),
      t = Math.round(this.seconds),
      u = this.jumpList[this.jumpList.length - 1];
    // Jumping from the cool-down means carrying on training: the route comes back.
    if (this.samples.length) {
      if (u && u.t === t) u.to = to;
      else if (to !== this.m) this.jumpList.push({ t, from: this.m, to });
    }
    this.m = to;
    if (this.phase === 'calm') {
      this.phase = 'route';
      this.tFase = 0;
    }
    this.protection.release();
    if (this.state === 'pause') this.reason = 'button';
  }
  /** Starts the cool-down from whatever is being asked for now. */
  coolDown(): void {
    if (this.phase === 'calm' || this.state === 'ended') return;
    const o = this.plan();
    this.calmTime = o.kind === 'watts' ? o.value : Math.round(this.a.ftp * 0.6);
    this.phase = 'calm';
    this.tFase = 0;
  }
  /** Ends the current phase. Returns whether that ends the session. */
  skipPhase(): boolean {
    if (this.phase === 'warm') {
      this.phase = 'route';
      this.tFase = 0;
      this.routeStart = this.seconds;
    } else if (this.phase === 'calm') this.end();
    return this.state === 'ended';
  }
}
