import { t } from '../i18n';
import { Cadence } from './cadence';
import { initiate, LIMITS, targetWatts, requestControl, gradient, type Notice, type Data, type Reply } from './ftms';

export interface Trainer {
  connect(): Promise<void>;
  transmit(command: Uint8Array, deadline?: number): Promise<Reply>;
  onReceive(f: (d: Data) => void): void;
  onDrop(f: () => void): void;
  /** Changes reported by the trainer, its own or from another device. */
  onWarn(f: (a: Notice) => void): void;
  disconnect(): Promise<void>;
  /** Most watts the trainer says it can hold, known after `connect`. */
  maxWatts?: number;
  /** Simulated one only: emits one reading per second. */
  heartbeat?(): void;
}
export type Command = { kind: 'watts'; value: number } | { kind: 'gradient'; value: number };
/** Order from another device, or `control` if it took control from us. */
export type Foreign = { t: number; kind: 'watts' | 'gradient' | 'control'; value: number | null };
export type State = 'free' | 'connecting' | 'ready' | 'fallen' | 'error';

/** What is wrong right now. The logic compares this, never the text on screen. */
export type NoticeId = 'rejection' | 'silence' | 'absent' | 'dropout' | 'control' | 'bluetooth' | 'cancelled';
const COMMAND_NOTICES: readonly (NoticeId | null)[] = ['silence', 'rejection', 'control'];
const RAMP = 10; // W per second
const INPUT_ENTRY = 100; // W of the first target, so as not to come in all at once
const SLOPE = 1; // slope points per second, riding or when coming back from a dropout
const RETRY = 2000;
const REPEAT = 2000; // ms between repeats of the order in force: another device may have changed it
const VALIDITY = 5000; // ms without data before it stops being treated as valid

const NO_CONTROL = 5; // FTMS code: the trainer no longer recognizes our control
/** As it travels over Bluetooth: whole watts, hundredths of slope and within the limits. */
const sent = ({ kind, value }: Command): number => {
  const [a, b] = LIMITS[kind],
    v = Math.min(b, Math.max(a, value));
  return kind === 'watts' ? Math.round(v) : Math.round(v * 100) / 100;
};
/** How much a trainer notification can wobble from its own rounding. */
const SLACK = { watts: 1, gradient: 0.1 } as const;
const message = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e));
function cause(m: string): NoticeId {
  if (m.startsWith('0x00')) return 'control';
  if (m === 'no response') return 'silence';
  if (/cancel/i.test(m)) return 'cancelled';
  if (/permission|powered off|unsupported/i.test(m)) return 'bluetooth';
  return 'absent';
}

export class Session {
  state: State = 'free';
  noticeId: NoticeId | null = null;
  /** The text of `noticeId`, or empty. */
  get notice(): string {
    return this.noticeId ? t(`trainer.${this.noticeId}`) : '';
  }
  /** Literal error of the last attempt, to diagnose later without the Mac at hand. */
  detail = '';
  confirmed: Command | null = null;
  data: Data = {};
  /** Set by the strap, if there is one. It overrides any heart rate the trainer might give. */
  heartRate: number | undefined;
  /** Orders that weren't from this app, with the second they arrived. */
  readonly foreignCommands: Foreign[] = [];
  private ownRoutes: { kind: string; value: number; en: number }[] = [];
  private foreign = -Infinity;
  private corrected = -Infinity;
  /** Consecutive unsuccessful repeats. A single one isn't reported to anyone; from two on, a warning is given and the full timeout is waited, in case the trainer is just slow. */ private failures = 0;
  private noControl = false;
  /** Goes up with each new order: that way a repeat knows it has gone stale. */ private turnNo = 0;
  private target: Command | null = null;
  private lastAttempt = 0;
  private busy = false;
  private opening = false;
  private closedShut = false;
  private gentle = false;
  /** Requested ramp: points or watts per second, and where it has got to, unrounded. */
  private pace: number | null = null;
  private advance: number | null = null;
  private seen = 0;
  private startPoint: number;
  private cadence = new Cadence();
  private rows: string[] = ['t,state,command,value,watts,rpm,kmh,ppm'];

  constructor(
    private r: Trainer,
    private clock: () => number = () => performance.now(),
  ) {
    this.startPoint = clock();
    r.onReceive((d) => {
      this.seen = this.clock();
      this.data = { ...this.data, ...d };
      if (d.rpm !== undefined) {
        const c = this.cadence.watch(d.rpm, this.data.watts ?? 0, this.seen);
        if (c === undefined) delete this.data.rpm;
        else this.data.rpm = c;
      }
    });
    r.onWarn((a) => this.listen(a));
    r.onDrop(() => {
      if (this.state !== 'ready') return;
      this.state = 'fallen';
      this.noticeId = 'dropout';
      this.confirmed = null;
      this.advance = null;
      this.gentle = true;
      this.data = {};
      this.lastAttempt = this.clock();
    });
  }

  async connect(): Promise<void> {
    this.state = 'connecting';
    this.noticeId = null;
    this.closedShut = false;
    if ((await this.open()) || this.closedShut) return;
    this.state = 'error';
    this.noticeId = cause(this.detail);
  }
  private async open(): Promise<boolean> {
    this.detail = '';
    try {
      await this.r.connect();
      const control = await this.r.transmit(requestControl());
      if (!control.ok) throw new Error(t('trainer.refused', { command: '0x00', code: control.sourceCode }));
      this.noControl = false;
      await this.startUp();
      if (this.closedShut) {
        await this.r.disconnect().catch(() => {});
        return false;
      }
      this.state = 'ready';
      this.noticeId = null;
      this.seen = this.clock();
      return true;
    } catch (e) {
      this.detail = message(e);
      return false;
    }
  }
  /** Some trainers don't accept the start command and obey all the same: it's noted and we carry on. */
  private async startUp(): Promise<void> {
    try {
      const r = await this.r.transmit(initiate());
      if (!r.ok) this.detail = t('trainer.refused', { command: '0x07', code: r.sourceCode });
    } catch (e) {
      if (message(e) !== 'no response') throw e;
      this.detail = '0x07 no response';
    }
  }
  /** Not awaited: it can take 8 s and the test's seconds keep running. */
  private reopen(): void {
    this.opening = true;
    void this.open().finally(() => {
      this.opening = false;
      this.lastAttempt = this.clock();
    });
  }

  /** Sets the target and sends the first step. The rest of the ramp goes out on each `tick`. With `seconds`, the change is spread over that time and the slope doesn't exceed one point per second; with 0 it happens at once. If the trainer rejects it, it's repeated after 10 s. */
  async send(o: Command, seconds?: number): Promise<boolean> {
    if (o.kind === 'watts') o = { kind: 'watts', value: Math.min(o.value, this.r.maxWatts ?? Infinity) };
    this.target = o;
    this.noticeId = null;
    this.advance = null;
    this.waiting = 0;
    const from = this.confirmed?.kind === o.kind ? this.confirmed.value : o.kind === 'watts' ? INPUT_ENTRY : 0;
    this.pace =
      seconds === 0 ? Infinity : seconds ? (o.kind === 'gradient' ? SLOPE : Math.max(0.1, Math.abs(o.value - from) / seconds)) : null;
    // A climb's goal changes every second: if this one's step has already gone out, only the goal is moved.
    if (seconds && o.kind === 'gradient' && this.confirmed?.kind === 'gradient' && (this.sending > 0 || this.clock() - this.die < 900))
      return true;
    return this.state === 'ready' ? this.step() : false;
  }
  private async step(): Promise<boolean> {
    const o = this.target!,
      turnNo = ++this.turnNo;
    const next: Command =
        o.kind === 'gradient' ? { kind: 'gradient', value: this.slope(o.value) } : { kind: 'watts', value: this.stair(o.value) },
      nextOne = this.nextOne;
    this.sending++;
    try {
      const r = await this.withControl(next, turnNo);
      if (!r) return false;
      if (!r.ok) {
        if (this.target === o) {
          this.noticeId = r.sourceCode === NO_CONTROL ? 'control' : 'rejection';
          this.waiting = this.clock() + (r.sourceCode === NO_CONTROL ? REPEAT : 10_000);
        }
        return false;
      }
      this.confirmed = next;
      this.advance = nextOne;
      this.die = this.clock();
      this.noticeId = null;
      if (next.value === o.value) this.gentle = false;
      return true;
    } catch {
      if (this.state === 'ready') this.noticeId = 'silence';
      return false;
    } finally {
      this.sending--;
    }
  }
  /** Sends an order and, if the trainer no longer recognizes our control, requests it and repeats the order once. If a newer one has gone out in the meantime, this one is abandoned: returns null. */
  private async withControl(o: Command, turnNo: number, deadline?: number): Promise<Reply | null> {
    for (let tryCount = 0; ; tryCount++) {
      if (this.noControl) {
        const c = await this.r.transmit(requestControl(), deadline);
        if (!c.ok) return { ...c, sourceCode: NO_CONTROL };
        this.noControl = false;
        if (turnNo !== this.turnNo) return null;
      }
      this.ownRoutes = this.ownRoutes.filter((p) => this.clock() - p.en < 10_000);
      this.ownRoutes.push({ kind: o.kind, value: sent(o), en: this.clock() });
      const r = await this.r.transmit(o.kind === 'watts' ? targetWatts(o.value) : gradient(o.value), deadline);
      if (r.ok || r.sourceCode !== NO_CONTROL) return r;
      this.noControl = true;
      if (tryCount) return r;
      if (turnNo !== this.turnNo) return null;
    }
  }
  /** Seconds since the session was created: those of `foreignCommands`. */
  get second(): number {
    return Math.round((this.clock() - this.startPoint) / 1000);
  }
  /** Another device is giving orders at the same time: it has happened twice in 5 minutes and the last one just happened. */
  get intruder(): boolean {
    const t = this.clock();
    return t - this.foreign < 10_000 && this.foreignCommands.filter((a) => t - this.startPoint - a.t * 1000 < 300_000).length >= 2;
  }
  private listen(a: Notice): void {
    if (this.state !== 'ready' || !this.confirmed) return;
    if (a.kind === 'control') this.noControl = true;
    else if (this.ownRoutes.some((p) => p.kind === a.kind && this.clock() - p.en < 10_000 && Math.abs(p.value - a.value) <= SLACK[a.kind]))
      return;
    this.foreign = this.clock();
    this.foreignCommands.push({ t: this.second, kind: a.kind, value: a.kind === 'control' ? null : a.value });
    if (this.foreignCommands.length > 500) this.foreignCommands.shift();
    // If the other one answers every correction, correcting instantly would be a war: at most once every second and a half; the repeat does the rest.
    if (this.foreign - this.corrected >= 1500) {
      this.corrected = this.foreign;
      void this.repeat();
    }
  }
  /** Resends what was already in force. Not awaited: a mute trainer can't stop the seconds. With a short timeout, so it doesn't queue ahead of a real order. */
  private async repeat(): Promise<void> {
    if (!this.confirmed || this.sending) return;
    this.sending++;
    this.die = this.clock();
    try {
      const r = await this.withControl(this.confirmed, this.turnNo, this.failures >= 2 ? undefined : 1000);
      if (!r) return;
      if (r.ok) {
        this.failures = 0;
        if (COMMAND_NOTICES.includes(this.noticeId)) this.noticeId = null;
      } else if (++this.failures >= 2) this.noticeId = r.sourceCode === NO_CONTROL ? 'control' : 'rejection';
    } catch {
      if (++this.failures >= 2 && this.state === 'ready') this.noticeId = 'silence';
    } finally {
      this.sending--;
    }
  }
  /** Normally the slope goes straight through. After a dropout it starts from flat, so the climb isn't hit all at once. */
  private slope(meta: number): number {
    if (!this.gentle && !this.pace) return (this.nextOne = meta);
    if (this.confirmed?.kind !== 'gradient') return (this.nextOne = 0);
    return this.toward(meta, this.gentle && !this.pace ? SLOPE : this.pace!);
  }
  private stair(meta: number): number {
    if (this.confirmed?.kind !== 'watts') return (this.nextOne = Math.min(meta, INPUT_ENTRY));
    return Math.round(this.toward(meta, this.pace ?? RAMP));
  }
  private die = -Infinity;
  private waiting = 0;
  private sending = 0;
  private nextOne: number | null = null;
  private toward(meta: number, step: number): number {
    const v = this.advance ?? this.confirmed!.value;
    return (this.nextOne = v < meta ? Math.min(meta, v + step) : Math.max(meta, v - step));
  }

  /** Once per second: reconnects, advances the ramp and records. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.state === 'fallen' && !this.opening && this.clock() - this.lastAttempt >= RETRY) this.reopen();
      if (this.state === 'ready') this.r.heartbeat?.();
      if (this.clock() - this.seen > VALIDITY) this.data = {};
      const o = this.target;
      if (
        this.state === 'ready' &&
        o &&
        (this.confirmed?.kind !== o.kind || this.confirmed.value !== o.value) &&
        !this.sending &&
        this.clock() >= this.waiting
      )
        void this.step(); // without awaiting: a slow or mute trainer can't eat seconds of the session
      else if (
        this.state === 'ready' &&
        o &&
        this.confirmed?.kind === o.kind &&
        this.confirmed.value === o.value &&
        this.clock() - this.die >= REPEAT
      )
        void this.repeat();
      this.noteDown();
    } finally {
      this.busy = false;
    }
  }
  private noteDown(): void {
    const { watts = '', rpm = '', kmh = '' } = this.data;
    const ppm = this.heartRate ?? this.data.ppm ?? '';
    const t = Math.round((this.clock() - this.startPoint) / 1000);
    this.rows.push([t, this.state, this.confirmed?.kind ?? '', this.confirmed?.value ?? '', watts, rpm, kmh, ppm].join(','));
  }
  exportTo(): string {
    return this.rows.join('\n') + '\n';
  }
  async closeUp(): Promise<void> {
    this.closedShut = true;
    this.target = null;
    this.state = 'free';
    await this.r.disconnect().catch(() => {});
  }
}
