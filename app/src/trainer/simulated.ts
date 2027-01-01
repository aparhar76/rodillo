import type { Notice, Data, Reply } from './ftms';
import type { Trainer } from './trainer';

/** Fake trainer: approaches the target with a time constant of 2 s. */
export class Simulated implements Trainer {
  sentCommands: Uint8Array[] = [];
  refuse = false;
  hush = false;
  absent = false;
  pedaling = true;
  maxWatts: number | undefined;
  tries = 0;
  hang = false;
  muted = false;
  rejectCommand: number | null = null;
  failure = '';
  private receive: (d: Data) => void = () => {};
  private dropout: () => void = () => {};
  private notify: (a: Notice) => void = () => {};
  stateless = false;
  meta = 90;
  private watts = 90;
  private before: number;
  constructor(private clock: () => number = () => performance.now()) {
    this.before = clock();
  }

  async connect(): Promise<void> {
    this.tries++;
    if (this.hang) return new Promise(() => {});
    if (this.failure) throw new Error(this.failure);
    if (this.absent) throw new Error('absent');
    this.before = this.clock();
  }
  async transmit(o: Uint8Array): Promise<Reply> {
    this.sentCommands.push(o);
    if (this.hush) throw new Error('no response');
    const d = new DataView(o.buffer);
    if (!this.refuse && o[0] === 0x05) this.meta = d.getInt16(1, true);
    if (!this.refuse && o[0] === 0x11) this.meta = Math.max(40, 110 + d.getInt16(3, true) * 0.25);
    if (!this.refuse && !this.stateless) {
      if (o[0] === 0x05) this.notify({ kind: 'watts', value: this.meta });
      if (o[0] === 0x11) this.notify({ kind: 'gradient', value: d.getInt16(3, true) / 100 });
    }
    const no = this.refuse || o[0] === this.rejectCommand;
    return { command: o[0]!, ok: !no, sourceCode: no ? 4 : 1 };
  }
  heartbeat(): void {
    if (this.muted) return;
    const t = this.clock(),
      dt = (t - this.before) / 1000;
    this.before = t;
    this.watts = this.pedaling ? this.watts + (this.meta - this.watts) * (1 - Math.exp(-dt / 2)) : 0;
    this.receive({ watts: Math.round(this.watts), rpm: this.pedaling ? 86 : 0, kmh: this.pedaling ? 27.5 : 0 });
  }
  onReceive(f: (d: Data) => void): void {
    this.receive = f;
  }
  onDrop(f: () => void): void {
    this.dropout = f;
  }
  onWarn(f: (a: Notice) => void): void {
    this.notify = f;
  }
  /** Another device is giving orders to the same trainer. */
  foreign(w: number): void {
    this.meta = w;
    if (!this.stateless) this.notify({ kind: 'watts', value: w });
  }
  removeControl(): void {
    this.notify({ kind: 'control' });
  }
  warns(a: Notice): void {
    this.notify(a);
  }
  fall(): void {
    this.dropout();
  }
  async disconnect(): Promise<void> {}
}
