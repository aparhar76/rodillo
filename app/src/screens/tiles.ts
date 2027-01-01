import { readSettings } from '../workout/settings';
import { calibrate, durationText } from '../workout/physics';
import { sessions, type SavedSession } from '../workout/saved';
import { sentSegments, segmentAt } from '../workout/target';
import { store } from '../metrics/store';
import { fitIn, line, profile } from '../widgets/trace';
import { whole, one } from '../widgets/texts';
import { locale, t as tx, tn } from '../i18n';
import type { Route } from '../route/route';

/** Minutes at the usual intensity, with the air resistance of its own ride. Without measured watts, at 65 % of FTP. */
export function minutes(r: Route, bounds?: Pick<Storage, 'getItem'>): number {
  const a = readSettings(r, bounds),
    mass = a.weight + a.bike,
    t = r.segments ? sentSegments(r, Number((bounds ?? localStorage).getItem('intensity')) || 100, a) : [],
    w = (m: number) => (t.length ? segmentAt(t, m).current.watts : a.ftp * 0.65);
  return durationText(r, w, { mass, dragArea: calibrate(r, mass).dragArea }) / 60;
}
export const inHours = (m: number) => {
  const q = Math.max(5, Math.round(m / 5) * 5);
  return q < 60 ? `${q} min` : `${Math.floor(q / 60)} h${q % 60 ? ` ${q % 60} min` : ''}`;
};
/** A route with a view of its own scenery, its track and its profile. */
export function tile(r: Route, photo: string | null, finishedOnes: readonly SavedSession[], open: () => void): HTMLElement {
  const b = document.createElement('button'),
    W = 600,
    H = 60;
  b.className = 'tile';
  b.innerHTML = `${photo ? `<img src="${photo}" alt="">` : ''}<span class="cover"></span><svg class="trace" viewBox="0 0 120 120" aria-hidden="true"><path d="${line(fitIn(r, 120, 120, 14).p)}"/></svg><span class="foot"><b></b><span></span><small></small></span><svg class="profile" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="padding" d="${profile(r, W, H)}L${W} ${H}L0 ${H}Z"/><path class="hairline" d="${profile(r, W, H)}"/></svg>`;
  b.querySelector('img')?.addEventListener('load', () => URL.revokeObjectURL(photo!));
  b.querySelector('b')!.textContent = r.name;
  b.querySelector('.foot > span')!.textContent = [
    `${one(r.extent / 1000)} km`,
    tx('screens.cardClimb', { m: whole(r.climbGain) }),
    tx('screens.cardTime', { time: inHours(minutes(r)) }),
  ]
    .map((t) => t.replace(/ /g, '\u00a0'))
    .join('   '); // each value wraps to the next line as a whole
  const n = finishedOnes.filter((g) => g.closedShut && !g.simulatedOne && g.route === r.id);
  const ridden = n.length
    ? tn('screens.ridden', n.length, { date: new Date(n[0]!.startPoint).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) })
    : tx('screens.notRidden');
  b.querySelector('small')!.textContent = r.approximate ? `${ridden} · ${tx('screens.approximate')}` : ridden;
  b.addEventListener('click', open);
  return b;
}
export const mySessions = () => sessions(store).catch(() => [] as SavedSession[]);
