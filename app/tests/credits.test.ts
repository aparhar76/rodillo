/** Everything in public/ that someone else made has to say so in docs/credits.md. */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const credits = readFileSync('../docs/credits.md', 'utf8');
const DRAWN = 'app/tools/leaves.py';
/** File, without extension, and what its credit says. */
const TEXTURES: Record<string, string> = {
  asphalt: 'polyhaven.com/a/asphalt_02',
  wall: 'polyhaven.com/a/mossy_stone_wall',
  moss: 'polyhaven.com/a/concrete_moss',
  meadow: 'polyhaven.com/a/leafy_grass',
  woodland: 'polyhaven.com/a/leaves_forest_ground',
  roofTile: 'polyhaven.com/a/clay_roof_tiles_02',
  plaster: 'polyhaven.com/a/damaged_plaster',
  leaves: DRAWN,
  rock: 'app/tools/rock.py',
  backgrounds: 'backgrounds.webp',
};
const SOUNDS: Record<string, string> = {
  car: 'car-passing-50km-h',
  motorbike: '2-motorcycle-passing',
  passengers: 'passage-of-a-train',
  freight: 'freight-train-crossing',
  horn: 'recent-car-horn',
};
const names = (folder: string) => readdirSync(`public/${folder}`).filter((f) => !f.startsWith('.')).map((f) => f.replace(/(_n)?\.\w+$/, ''));

test.each([
  ['tex', TEXTURES],
  ['sounds', SOUNDS],
])('everything in public/%s is credited', (folder, credit) => {
  for (const n of names(folder)) {
    expect(credit[n], `${folder}/${n} has no credit here: add it, and to docs/credits.md`).toBeTruthy();
    expect(credits, `${folder}/${n}`).toContain(credit[n]!);
  }
});
test('every car is credited', () => {
  // cars.bin and cars.json hold the shapes; far, all of them seen from afar.
  for (const n of names('cars').filter((n) => n !== 'cars' && n !== 'far')) expect(credits, n).toContain(`| \`${n}\` |`);
});
test('nothing else lands in public/ unnoticed', () => {
  const known = ['cars', 'demo', 'routes', 'sounds', 'tex'];
  expect(readdirSync('public').filter((f) => !f.startsWith('.') && !known.includes(f))).toEqual([]);
});
