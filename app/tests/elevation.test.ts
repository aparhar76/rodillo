import { afterEach, expect, test } from 'vitest';
import { setLang } from '../src/i18n';
import { gradients } from '../src/workout/climbs';
import { drawElevation } from '../src/widgets/elevation';
import { route } from './madeUp';

const profile = (extent: number, y: (m: number) => number) => {
  const centerline = new Float32Array((extent / 10 + 1) * 5);
  for (let i = 0; i * 10 <= extent; i++) centerline.set([i * 10, y(i * 10), 0, 0, 6], i * 5);
  return { ...route({ extent, step: 10 }), centerline };
};
afterEach(() => setLang('en'));

test('the route is cut where its gradient changes', () => {
  const hill = profile(6000, (m) => (m < 2000 ? 100 : m < 4000 ? 100 + (m - 2000) * 0.06 : 220 - (m - 4000) * 0.04));
  const b = gradients(hill);
  expect(b.map((q) => Math.round(q.pct) || 0)).toEqual([0, 6, -4]);
  expect(b[1]!.start).toBeCloseTo(2000, -2);
  expect(b[1]!.until).toBeCloseTo(4000, -2);
});
test('from 300 m to 220 km, the pieces cover the whole route and each one has room for its figure', () => {
  for (const extent of [300, 1000, 27_000, 220_000]) {
    const b = gradients(profile(extent, (m) => 500 + 400 * Math.sin((m / extent) * 40)));
    expect(b[0]!.start).toBe(0);
    expect(b[b.length - 1]!.until).toBeCloseTo(extent, 3);
    b.forEach((q, i) => {
      if (i) expect(q.start).toBe(b[i - 1]!.until);
      expect(q.until - q.start).toBeGreaterThanOrEqual(extent / 14 - 0.01);
    });
  }
});
test('a flat route is a single piece, and what color says is also written', () => {
  expect(gradients(profile(5000, () => 12))).toHaveLength(1);
  expect(drawElevation(profile(5000, () => 12))).not.toMatch(/NaN|Infinity/);
  setLang('es');
  const html = drawElevation(profile(6000, (m) => (m < 3000 ? m * 0.06 : 180 - (m - 3000) * 0.04)));
  expect(html).toContain('Altimetría, de 0 a 180 m de altitud. Pendiente por tramos: 6 %, −4 %');
  expect(html).toContain('class="z5"');
  expect(html).toContain('class="flat"');
});
