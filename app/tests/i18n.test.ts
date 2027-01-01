import { afterEach, expect, test } from 'vitest';
import { detect, num, setLang } from '../src/i18n';

const files = import.meta.glob('../src/i18n/strings/*.ts', { eager: true }) as Record<
  string,
  Record<string, { en: Record<string, string>; es: Record<string, string> }>
>;
const areas = Object.values(files).flatMap((f) => Object.entries(f));
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

afterEach(() => setLang('en'));

test('the language is the first one of the device: Spanish in any variant, English for the rest', () => {
  expect(detect(['es-ES', 'en'])).toBe('es');
  expect(detect(['es-419'])).toBe('es');
  expect(detect(['ca-ES', 'es'])).toBe('en');
  expect(detect(['de'])).toBe('en');
  expect(detect([])).toBe('en');
});

test.each(areas)('%s has the same keys and the same parameters in both languages', (_, { en, es }) => {
  expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
  for (const k of Object.keys(en)) expect([k, holes(es[k]!)]).toEqual([k, holes(en[k]!)]);
});

test.each(areas)('%s keeps no Spanish in the English texts', (_, { en }) => {
  for (const [k, v] of Object.entries(en))
    expect([k, /[áéíóúñ¿¡]|\b(el|los|las|que|una|del|para|con)\b/i.test(v.replace(/©[^·]*/g, ''))]).toEqual([k, false]);
});

test('numbers follow the language', () => {
  expect(num(1248)).toBe('1,248');
  expect(num(6.25, 1)).toBe('6.3');
  setLang('es');
  expect(num(1248)).toBe('1248');
  expect(num(6.25, 1)).toBe('6,3');
});

test('the four ways to ride fit on one line, side by side', () => {
  const { screens } = Object.fromEntries(areas) as Record<string, { en: Record<string, string>; es: Record<string, string> }>;
  for (const l of ['en', 'es'] as const)
    for (const k of ['ergOfRoute', 'fixedWatts', 'realGradient', 'workout']) expect(screens![l][k]!.length, `${l}.${k}`).toBeLessThanOrEqual(10);
});
