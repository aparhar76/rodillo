import { t } from '../i18n';
import { distance, one } from '../widgets/texts';
import type { SavedSession } from './saved';
import { pointAt, type Reference, type Route } from '../route/route';

export type Climb = { start: number; until: number; climbGain: number; average: number };
const CELL = 50;
/** Climbs of 500 m or more averaging 3 % or more. Two less than 200 m apart are one, and on a long mountain pass also with a flat stretch of up to 8 % of what has been climbed, as long as it does not descend. */
export function climbList(r: Route): Climb[] {
  const n = Math.floor(r.extent / CELL),
    y = Array.from({ length: n + 1 }, (_, i) => pointAt(r, i * CELL).y),
    rawFiles: [number, number][] = [];
  for (let i = 0; i < n; i++)
    if (y[i + 1]! - y[i]! >= CELL * 0.02) {
      const u = rawFiles[rawFiles.length - 1];
      if (u && ((i - u[1]) * CELL < 200 || (i - u[1] < (u[1] - u[0]) * 0.08 && y[u[1]]! - y[i]! < 10))) u[1] = i + 1;
      else rawFiles.push([i, i + 1]);
    }
  return rawFiles
    .map(([a, b]) => ({ start: a * CELL, until: b * CELL, climbGain: y[b]! - y[a]!, average: (100 * (y[b]! - y[a]!)) / ((b - a) * CELL) }))
    .filter((s) => s.until - s.start >= 500 && s.average >= 3);
}
export type Block = { start: number; until: number; pct: number; y0: number; y1: number };
/** The climb in round-number pieces, as few as needed to see where it bites: between 4 and 12. A short remainder is added to the last one. */
export function climbProfile(r: Route, s: Pick<Climb, 'start' | 'until'>): Block[] {
  const extent = s.until - s.start,
    step = [100, 200, 250, 500, 1000, 2000, 5000].find((p) => extent / p <= 12) ?? extent / 12,
    n = Math.max(1, Math.floor(extent / step + 0.5));
  return Array.from({ length: n }, (_, i) => {
    const start = s.start + i * step,
      until = i === n - 1 ? s.until : start + step,
      y0 = pointAt(r, start).y,
      y1 = pointAt(r, until).y;
    return { start, until, y0, y1, pct: (100 * (y1 - y0)) / (until - start) };
  });
}
/** The whole route in pieces of even gradient, cut where it changes the most. None is shorter than a fourteenth of the route, so that its percentage fits. */
export function gradients(r: Route): Block[] {
  const n = Math.max(20, Math.min(600, Math.round(r.extent / CELL))),
    m = (i: number) => (i / n) * r.extent,
    y = Array.from({ length: n + 1 }, (_, i) => pointAt(r, m(i)).y),
    least = Math.ceil(n / 14),
    enough = Math.max(3, (Math.max(...y) - Math.min(...y)) * 0.03);
  /** The point of a piece that strays the most from its straight line. */
  const bend = (a: number, b: number) => {
    let i = 0,
      d = enough;
    for (let k = a + least; k <= b - least; k++) {
      const e = Math.abs(y[k]! - y[a]! - ((y[b]! - y[a]!) * (k - a)) / (b - a));
      if (e > d) [i, d] = [k, e];
    }
    return { a, b, i };
  };
  const pieces = [bend(0, n)];
  for (let k = 0; k < pieces.length; ) {
    const { a, b, i } = pieces[k]!;
    if (i) pieces.splice(k, 1, bend(a, i), bend(i, b));
    else k++;
  }
  return pieces.map(({ a, b }) => ({ start: m(a), until: m(b), y0: y[a]!, y1: y[b]!, pct: (100 * (y[b]! - y[a]!)) / (m(b) - m(a)) }));
}
/** In the kilometer before, what is coming. The last 30 m already count as the climb. */
export const climbNotice = (s: readonly Climb[], m: number): string => {
  const q = s.find((x) => x.start - m > 30 && x.start - m <= 1000);
  return q ? t('workout.climbAhead', { left: distance(q.start - m), length: distance(q.until - q.start), pct: one(q.average) }) : '';
};
/** The two biggest climbs, with 80 m of elevation gain or more, each starting 200 m before its foot. */
export const atFoot = (s: readonly Climb[]): { m: number; climb: Climb }[] =>
  s
    .filter((q) => q.climbGain >= 80 && q.start > 500)
    .sort((a, b) => b.climbGain - a.climbGain)
    .slice(0, 2)
    .sort((a, b) => a.start - b.start)
    .map((climb) => ({ m: climb.start - 200, climb }));
/** The next village in the direction of travel. */
export const upcoming = (r: Route, m: number): Reference | null => r.references.find((x) => x.kind === 'village' && x.m > m + 20) ?? null;
/** The last village passed. */
export const locale = (r: Route, m: number): string => {
  let s = '';
  for (const x of r.references) if (x.kind === 'village' && x.m <= m + 1) s = x.name;
  return s;
};

export type ClimbDone = {
  climb: Climb;
  seconds: number;
  watts: number | null;
  /** Meters of elevation gain per hour. */ metersPerHour: number;
  /** Seconds less than the previous best, or more if negative. */ wins: number | null;
};
type Motion = Pick<SavedSession, 'samples'>;
/** Samples of the best time it was done complete and in one go: from the foot, with no jumps along the way and up to the top, with 20 m of slack in case it ends at the finish. */
function onClimb(q: Climb, g: Motion): SavedSession['samples'] | null {
  const f = g.samples;
  let best: SavedSession['samples'] | null = null,
    from = -1;
  for (let i = 0; i < f.length; i++) {
    const x = f[i]!,
      y = f[i - 1],
      jump = !y || Math.abs(x.m - y.m) > 80;
    if (jump) from = -1;
    if (x.m >= q.start && x.m <= q.start + 60 && (jump || y.m < q.start)) from = i;
    const z = f[i + 1],
      short = !z || Math.abs(z.m - x.m) > 80;
    if (from >= 0 && (x.m >= q.until || (short && x.m >= q.until - 20))) {
      const v = f.slice(from, i + 1);
      from = -1;
      if (!best || v[v.length - 1]!.t - v[0]!.t < best[best.length - 1]!.t - best[0]!.t) best = v;
    }
  }
  return best;
}
export function climbsDone(slopes: readonly Climb[], g: Motion, before: readonly Motion[]): ClimbDone[] {
  return slopes.flatMap((climb) => {
    const v = onClimb(climb, g);
    if (!v) return [];
    const takesLong = (f: SavedSession['samples']) => f[f.length - 1]!.t - f[0]!.t,
      seconds = takesLong(v);
    if (seconds <= 0) return [];
    const w = v.flatMap((x) => (x.w === null ? [] : [x.w])),
      others = before.flatMap((o) => {
        const f = onClimb(climb, o);
        return f && takesLong(f) > 0 ? [takesLong(f)] : [];
      });
    return [
      {
        climb,
        seconds,
        watts: w.length ? w.reduce((p, q) => p + q, 0) / w.length : null,
        metersPerHour: (climb.climbGain / seconds) * 3600,
        wins: others.length ? Math.min(...others) - seconds : null,
      },
    ];
  });
}
