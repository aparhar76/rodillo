// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import type { SavedSession } from '../src/workout/saved';
import { zonesMap, byZones } from '../src/screens/map';
import { inHours, minutes, tile } from '../src/screens/tiles';
import { fitIn } from '../src/widgets/trace';
import { whole } from '../src/widgets/texts';
import { coverImage } from '../src/route/library';
import type { SceneView } from '../src/valley/scene';
import { requestScene, lend, pickUp, release } from '../src/valley/borrowed';
import { withFocus, stepper } from '../src/widgets/list';
import { setLang } from '../src/i18n';
import { route } from './madeUp';

const AJ = { weight: 75, bike: 9, minimum: 90, adjustment: 0, ftp: 200, maxHeartRate: 190 },
  m = (x: number, w: number | null) => ({ t: x, m: x, done: x, w, obj: 1, rpm: 1, ppm: 1, kmh: 25 });
const g = (samples: SavedSession['samples'], c: Partial<SavedSession> = {}) =>
  ({ route: 'abc123', closedShut: true, startPoint: '2026-12-24T10:00:00Z', settings: AJ, samples, ...c }) as SavedSession;
test('the layout fits in its box and the way out does not overlap the way back', () => {
  const { p } = fitIn(route(), 400, 420, 30, 4);
  expect(p.every(([x, y]) => x >= 25 && x <= 375 && y >= 25 && y <= 395 && Number.isFinite(x + y))).toBe(true);
  expect(Math.abs(p[2]![1] - p[p.length - 3]![1])).toBeCloseTo(8, 0);
});
test('each segment carries the zone of what was done, and what was not covered stays uncoloured', () => {
  const meters = Array.from({ length: 11 }, (_, i) => i * 100);
  expect(byZones(g([m(10, 100), m(150, 100), m(250, 170), m(450, 170)]), meters)).toEqual([
    { zone: 1, from: 0, to: 2 },
    { zone: 3, from: 2, to: 5 },
    { zone: 0, from: 5, to: 10 },
  ]);
  expect(byZones(g([]), meters)).toEqual([{ zone: 0, from: 0, to: 10 }]);
  expect(zonesMap(route(), g([]), 400, 420)).not.toContain('NaN');
});
test('the card writes the name as text and counts only its real sessions', () => {
  const s = [
      g([]),
      g([], { startPoint: '2026-12-20T10:00:00Z' }),
      g([], { simulatedOne: true }),
      g([], { route: 'another' }),
      g([], { closedShut: false }),
    ],
    t = tile(route({ name: '<img src=x onerror=alert(1)>', climbGain: 1248 }), null, s, () => {});
  expect(t.querySelector('img')).toBeNull();
  expect(t.textContent).toContain('<img src=x');
  expect(t.textContent).toContain('1,248\u00a0m\u00a0of\u00a0climbing');
  expect(t.textContent).toContain('Ridden 2 times, last on December 24');
  expect(tile(route(), null, [], () => {}).textContent).toContain('Not ridden yet');
  expect(tile(route(), null, [], () => {}).textContent).not.toContain('Approximate');
  expect(tile(route({ approximate: true }), null, [], () => {}).textContent).toContain('Not ridden yet · Approximate scenery');
  setLang('es');
  const e = tile(route({ climbGain: 1248 }), null, s, () => {});
  setLang('en');
  expect(e.textContent).toContain('1.248\u00a0m\u00a0de\u00a0subida');
  expect(e.textContent).toContain('2 veces, la última el 24 de diciembre');
});
test('estimated duration and formats', () => {
  expect(minutes(route(), { getItem: () => null })).toBeGreaterThan(1);
  expect(minutes({ ...route(), segments: null, real: null }, { getItem: () => null })).toBeLessThan(10);
  expect([inHours(82), inHours(60), inHours(47), inHours(1)]).toEqual(['1 h 20 min', '1 h', '45 min', '5 min']);
  expect(whole(1248)).toBe('1,248');
  setLang('es');
  const w = whole(1248);
  setLang('en');
  expect(w).toBe('1.248');
});
test('a route without a cover still opens', async () => {
  expect(
    await coverImage(async () => {
      throw new Error('missing');
    }),
  ).toBeNull();
});
/** Fake scenes that count how many are open and take as long as they're told. */
let openRoutes = 0,
  lists: (() => void)[] = [];
const create = (fails = false) =>
  (async (_l: unknown, _m: unknown, _r: unknown, _f: unknown, op: { alive?: () => boolean }) => {
    await new Promise<void>((ok) => lists.push(ok));
    if (fails) throw new Error('no 3D');
    if (!op.alive!()) throw new Error('cancelled');
    openRoutes++;
    return {
      closeUp: () => {
        openRoutes--;
      },
    } as unknown as SceneView;
  }) as never;
const r = (id: string) => route({ id }),
  read = async () => new ArrayBuffer(0),
  passes = async () => {
    lists.splice(0).forEach((f) => f());
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
beforeEach(() => {
  release();
  openRoutes = 0;
  lists = [];
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ isContextLost: () => false })) as never;
});
test('the scene is lent even while still loading, and there is only one', async () => {
  lend(requestScene(r('a'), read, 0, create()));
  const q = pickUp('a');
  await passes();
  const p = await q;
  expect(p).not.toBeNull();
  expect(openRoutes).toBe(1);
  p!.release();
  p!.release();
  expect(openRoutes).toBe(0);
  expect(await pickUp('a')).toBeNull();
});
test("releasing it halfway cancels the load, and another route's is closed", async () => {
  requestScene(r('a'), read, 0, create()).release();
  await passes();
  expect(openRoutes).toBe(0);
  lend(requestScene(r('b'), read, 0, create()));
  await passes();
  expect(openRoutes).toBe(1);
  expect(await pickUp('another')).toBeNull();
  expect(openRoutes).toBe(0);
});
test('if loading fails or the iPad kills the graphics, it is not lent', async () => {
  lend(requestScene(r('a'), read, 0, create(true)));
  const q = pickUp('a');
  await passes();
  expect(await q).toBeNull();
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ isContextLost: () => true })) as never;
  lend(requestScene(r('a'), read, 0, create()));
  await passes();
  expect(await pickUp('a')).toBeNull();
  expect(openRoutes).toBe(0);
});
test('on changing a figure the focus stays on its button', () => {
  const d = document.createElement('div');
  document.body.append(d);
  let v = 100;
  const swatch = () =>
    withFocus(d, () =>
      d.replaceChildren(
        stepper('Intensity', `${v}%`, (s) => {
          v += s * 5;
          swatch();
        }),
      ),
    );
  swatch();
  const b = d.querySelector<HTMLButtonElement>('[aria-label="Intensity, more"]')!;
  b.focus();
  b.click();
  expect(d.textContent).toContain('105%');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Intensity, more');
});
