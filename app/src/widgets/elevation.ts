import { t } from '../i18n';
import { gradients } from '../workout/climbs';
import { pointAt, type Route } from '../route/route';
import { slopeColor } from './strip';
import { one, whole } from './texts';

const WIDTH = 1000,
  HIGH = 100;
/** Round kilometers for the foot: three to five of them. */
const marks = (extent: number): number[] => {
  const step = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000].find((p) => extent / p <= 5) ?? extent / 4;
  return Array.from({ length: Math.floor(extent / step) + 1 }, (_, i) => i * step).filter((m) => m <= extent * 0.94);
};
/** The whole route seen from the side: climbs in the color of their slope, the rest in grey, and the percentage of every piece written below. */
export function drawElevation(r: Route): string {
  const b = gradients(r).map((q) => ({ ...q, pct: Math.round(q.pct) || 0 })), // the color goes by the figure that is read
    N = 300,
    at = (m: number) => pointAt(r, m).y,
    ys = Array.from({ length: N + 1 }, (_, i) => at((i / N) * r.extent)),
    low = Math.min(...ys),
    high = Math.max(...ys),
    tall = Math.max(30, high - low),
    x = (m: number) => ((m / r.extent) * WIDTH).toFixed(1),
    y = (v: number) => (HIGH - 8 - ((v - low) / tall) * (HIGH - 12)).toFixed(1),
    pct = (v: number) => String(v).replace('-', '−');
  const shapes = b
    .map((q) => {
      const inside = ys.map((v, i) => [(i / N) * r.extent, v] as const).filter(([m]) => m > q.start && m < q.until),
        top = [[q.start, at(q.start)] as const, ...inside, [q.until, at(q.until)] as const].map(([m, v]) => `${x(m)},${y(v)}`).join(' ');
      return `<polygon class="${q.pct < 1 ? 'flat' : `z${slopeColor(q.pct)}`}" points="${x(q.start)},${HIGH} ${top} ${x(q.until)},${HIGH}"/>`;
    })
    .join('');
  const line = ys.map((v, i) => `${x((i / N) * r.extent)},${y(v)}`).join(' '),
    says = t('widgets.elevationSays', { low: whole(low), high: whole(high), list: b.map((q) => t('widgets.percent', { v: pct(q.pct) })).join(', ') }),
    km = (m: number) => (r.extent < 3000 ? one(m / 1000) : whole(m / 1000));
  return `<figure class="elevation" role="img" aria-label="${says}"><span class="summits"><b>${whole(high)} m</b><b>${whole(low)} m</b></span><div class="side"><svg viewBox="0 0 ${WIDTH} ${HIGH}" preserveAspectRatio="none">${shapes}<polyline points="${line}"/></svg><p class="slopes">${b.map((q) => `<b${q.pct < 1 ? '' : ' class="up"'} style="left:${(((q.start + q.until) / 2 / r.extent) * 100).toFixed(2)}%">${pct(q.pct)}</b>`).join('')}</p><p class="kms">${marks(r.extent)
    .map((m) => `<b style="left:${((m / r.extent) * 100).toFixed(2)}%">${km(m)}</b>`)
    .join('')}</p></div><span class="units"><b>%</b><b>km</b></span></figure>`;
}
