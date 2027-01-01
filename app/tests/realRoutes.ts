import { existsSync, readdirSync, readFileSync } from 'node:fs';

export const folder = new URL('../public/routes/', import.meta.url);
const inSpace = (f: string) => new TextDecoder().decode(readFileSync(new URL(f, folder)).subarray(0, 60_000)).includes('"kind":"space"'),
  all = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.route')) : [];
/** Whatever is in public/routes/ on this Mac: roads on Earth, with their ride and their chunks, and circuits in space, which have neither. */
export const spaceRoutes = all.filter(inSpace),
  earthRoutes = all.filter((f) => !spaceRoutes.includes(f));
/** Those made from a ride with power: a GPX without watts has nothing to compare with. */
export const poweredRoutes = earthRoutes.filter((f) =>
  new TextDecoder().decode(readFileSync(new URL(f, folder)).subarray(0, 60_000)).includes('"real.f32"'),
);
