/** Messages of the Bluetooth Fitness Machine (FTMS) profile. No Bluetooth: just bytes. */
export const UUID = { service: 0x1826, data: 0x2ad2, control: 0x2ad9, state: 0x2ada, capabilities: 0x2acc, powerRange: 0x2ad8 };
/** Last barrier: each mode's limit, which is lower, is set by `workout/`. */
export const LIMITS = { watts: [0, 700], gradient: [-10, 16] } as const;

const ROLLING_RESISTANCE = 0x28; // 0.0040 in units of 0.0001
const AIR = 0x33; // 0.51 kg/m in units of 0.01

function clampRange(v: number, [min, max]: readonly [number, number]): number {
  if (!Number.isFinite(v)) throw new RangeError(`Invalid value: ${v}`);
  return Math.min(max, Math.max(min, v));
}
function command(sourceCode: number, ints16: number[] = [], bytes: number[] = []): Uint8Array {
  const d = new DataView(new ArrayBuffer(1 + ints16.length * 2 + bytes.length));
  d.setUint8(0, sourceCode);
  ints16.forEach((v, i) => d.setInt16(1 + i * 2, v, true));
  bytes.forEach((v, i) => d.setUint8(1 + ints16.length * 2 + i, v));
  return new Uint8Array(d.buffer);
}

export const requestControl = () => command(0x00);
export const initiate = () => command(0x07);
export const targetWatts = (w: number) => command(0x05, [Math.round(clampRange(w, LIMITS.watts))]);
export const gradient = (percentage: number) =>
  command(0x11, [0, Math.round(clampRange(percentage, LIMITS.gradient) * 100)], [ROLLING_RESISTANCE, AIR]);

export type Reply = { command: number; ok: boolean; sourceCode: number };
export function readResponse(d: DataView): Reply | null {
  if (d.byteLength < 3 || d.getUint8(0) !== 0x80) return null;
  const sourceCode = d.getUint8(2);
  return { command: d.getUint8(1), ok: sourceCode === 1, sourceCode };
}

/** What the trainer reports on 0x2ADA when it changes, whether this app or another device asked for it. */
export type Notice = { kind: 'watts' | 'gradient'; value: number } | { kind: 'control' };
export function readState(d: DataView): Notice | null {
  const c = d.byteLength ? d.getUint8(0) : 0;
  if (c === 0xff) return { kind: 'control' };
  if (c === 0x08 && d.byteLength >= 3) return { kind: 'watts', value: d.getInt16(1, true) };
  if (c === 0x12 && d.byteLength >= 5) return { kind: 'gradient', value: d.getInt16(3, true) / 100 };
  return null;
}

/** Most watts of 0x2AD8 (minimum, maximum and step). Undefined if it makes no sense: an odd trainer must not end up with no resistance. */
export function readMaxWatts(d: DataView): number | undefined {
  const w = d.byteLength >= 4 ? d.getInt16(2, true) : 0;
  return w >= 100 ? w : undefined;
}

export type Data = { kmh?: number; rpm?: number; watts?: number; ppm?: number };

/** Fields of 0x2AD2 in order. Bit 0 is inverted: at 0, speed is present. */
const FIELDS: { bit: number; extent: number; read?: (d: DataView, i: number, o: Data) => void }[] = [
  {
    bit: 0,
    extent: 2,
    read: (d, i, o) => {
      o.kmh = d.getUint16(i, true) / 100;
    },
  },
  { bit: 1, extent: 2 },
  {
    bit: 2,
    extent: 2,
    read: (d, i, o) => {
      o.rpm = d.getUint16(i, true) / 2;
    },
  },
  { bit: 3, extent: 2 },
  { bit: 4, extent: 3 },
  { bit: 5, extent: 2 },
  {
    bit: 6,
    extent: 2,
    read: (d, i, o) => {
      o.watts = d.getInt16(i, true);
    },
  },
  { bit: 7, extent: 2 },
  { bit: 8, extent: 5 },
  {
    bit: 9,
    extent: 1,
    read: (d, i, o) => {
      o.ppm = d.getUint8(i);
    },
  },
];
export function readData(d: DataView): Data | null {
  if (d.byteLength < 2) return null;
  const marks = d.getUint16(0, true) ^ 1;
  const o: Data = {};
  let i = 2;
  for (const c of FIELDS) {
    if (!(marks & (1 << c.bit))) continue;
    if (i + c.extent > d.byteLength) return null;
    c.read?.(d, i, o);
    i += c.extent;
  }
  return o;
}
