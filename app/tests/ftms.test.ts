import { expect, test } from 'vitest';
import { initiate, readData, readMaxWatts, readState, readResponse, targetWatts, requestControl, gradient } from '../src/trainer/ftms';

const dv = (b: number[]) => new DataView(Uint8Array.from(b).buffer);

test('commands without parameters', () => {
  expect([...requestControl()]).toEqual([0x00]);
  expect([...initiate()]).toEqual([0x07]);
});
test('the watt target is limited to between 0 and 400', () => {
  expect([...targetWatts(150)]).toEqual([0x05, 0x96, 0x00]);
  expect([...targetWatts(900)]).toEqual([0x05, 0xbc, 0x02]);
  expect([...targetWatts(-5)]).toEqual([0x05, 0x00, 0x00]);
});
test('slope is limited to between -10 and 16 %', () => {
  expect([...gradient(3)]).toEqual([0x11, 0, 0, 0x2c, 0x01, 0x28, 0x33]);
  expect([...gradient(25)].slice(3, 5)).toEqual([0x40, 0x06]);
  expect([...gradient(-25)].slice(3, 5)).toEqual([0x18, 0xfc]);
});
test('a value that is not a number is rejected', () => {
  expect(() => targetWatts(NaN)).toThrow(RangeError);
  expect(() => gradient(Infinity)).toThrow(RangeError);
});
test('trainer responses', () => {
  expect(readResponse(dv([0x80, 0x05, 0x01]))).toEqual({ command: 5, ok: true, sourceCode: 1 });
  expect(readResponse(dv([0x80, 0x05, 0x04]))!.ok).toBe(false);
  expect(readResponse(dv([0x80, 0x05]))).toBeNull();
  expect(readResponse(dv([0x02, 0x05, 0x01]))).toBeNull();
});
test('the most watts the trainer can hold, only if it makes sense', () => {
  expect(readMaxWatts(dv([0, 0, 0x08, 0x07, 1, 0]))).toBe(1800);
  expect(readMaxWatts(dv([0, 0, 0, 0, 1, 0]))).toBeUndefined();
  expect(readMaxWatts(dv([0, 0]))).toBeUndefined();
});
test('data with speed, cadence and power', () => {
  expect(readData(dv([0x44, 0x00, 0x50, 0x0a, 0xb0, 0x00, 0xa2, 0x00]))).toEqual({ kmh: 26.4, rpm: 88, watts: 162 });
});
test('intermediate distance and resistance do not shift the power field', () => {
  const d = dv([0x74, 0x00, 0x50, 0x0a, 0xb0, 0x00, 0x10, 0x20, 0x00, 0x05, 0x00, 0xa2, 0x00]);
  expect(readData(d)).toEqual({ kmh: 26.4, rpm: 88, watts: 162 });
});
test('energy before heart rate', () => {
  expect(readData(dv([0x01, 0x03, 1, 0, 2, 0, 3, 146]))).toEqual({ ppm: 146 });
});
test('short frames are ignored and one with no fields gives an empty result', () => {
  expect(readData(dv([0x44, 0x00, 0x50]))).toBeNull();
  expect(readData(dv([0x44]))).toBeNull();
  expect(readData(dv([0x01, 0x00]))).toEqual({});
});
test('status notifications: target, slope, control lost and what does not matter', () => {
  expect(readState(dv([0x08, 0x61, 0x00]))).toEqual({ kind: 'watts', value: 97 });
  expect(readState(dv([0x12, 0, 0, 0x2c, 0x01, 0x28, 0x33]))).toEqual({ kind: 'gradient', value: 3 });
  expect(readState(dv([0xff]))).toEqual({ kind: 'control' });
  expect(readState(dv([0x04]))).toBeNull();
  expect(readState(dv([0x08, 0x61]))).toBeNull();
});
