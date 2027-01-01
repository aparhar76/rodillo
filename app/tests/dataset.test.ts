import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const files = (ext: string) =>
  readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith(ext))
    .map((f) => readFileSync(`src/${f}`, 'utf8'));

test('every data attribute in the stylesheets is written the way the page writes it', () => {
  const inCss = new Set(files('.css').flatMap((c) => [...c.matchAll(/\[data-([A-Za-z-]+)/g)].map((m) => m[1]!)));
  expect(inCss.size).toBeGreaterThan(5);
  const kebab = (k: string) => k.replace(/[A-Z]/g, (l) => `-${l.toLowerCase()}`),
    code = files('.ts').join('\n'),
    written = new Set([
      ...[...code.matchAll(/dataset\.([A-Za-z]+)/g)].map((m) => kebab(m[1]!)),
      ...[...code.matchAll(/data-([a-z-]+)=/g)].map((m) => m[1]!),
    ]);
  expect([...inCss].filter((k) => !written.has(k))).toEqual([]);
});
