import { COVER_CELLS, corner, SIDE as CHUNK, GROUND } from '../world/build';
import type { World } from '../world/world';
import type { ChunkReady } from '../world/prepare';
import { pointAt, type Route } from '../route/route';

const SIDE = 210,
  VIEW_SPAN = 420; // dots on screen and meters covered
const TINT_COLOR: Record<number, [number, number, number]> = {
  [GROUND.meadow]: [104, 128, 74],
  [GROUND.edge]: [104, 128, 74],
  [GROUND.woodland]: [47, 74, 48],
  [GROUND.scrub]: [82, 101, 62],
  [GROUND.water]: [74, 124, 150],
  [GROUND.built]: [98, 104, 84],
  [GROUND.roadway]: [104, 128, 74],
};

/** Map of the valley seen from above, rotated to the direction of travel. Each chunk is drawn once. */
export function createMinimap(drawingArea: HTMLCanvasElement, route: Route, world: Pick<World, 'near'>) {
  const dpr = Math.min(2, devicePixelRatio),
    q = (SIDE * dpr) / VIEW_SPAN; // pixels per meter
  drawingArea.width = drawingArea.height = SIDE * dpr;
  drawingArea.style.width = drawingArea.style.height = `${SIDE}px`;
  const flatPlanes = new Map<string, HTMLCanvasElement>();
  let doneItems = 0;
  const INK = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) INK.set([...(TINT_COLOR[i] ?? [82, 101, 62]), 255], i * 4);
  const INK32 = new Uint32Array(INK.buffer);
  const strokeLine = (
    f: CanvasRenderingContext2D,
    l: readonly (readonly number[])[],
    color: string,
    thickness: number,
    script: number[] = [],
  ) => {
    f.beginPath();
    l.forEach((e, i) => (i ? f.lineTo(e[0]!, e[2]!) : f.moveTo(e[0]!, e[2]!)));
    f.strokeStyle = color;
    f.lineWidth = thickness;
    f.setLineDash(script);
    f.stroke();
    f.setLineDash([]);
  };
  /** One new one at a time: two in a row were noticeable while riding. The missing one comes out on the next draw, a tenth later. */
  function flatPlane(t: ChunkReady): HTMLCanvasElement | null {
    const done = flatPlanes.get(t.keyName);
    if (done) {
      flatPlanes.delete(t.keyName);
      flatPlanes.set(t.keyName, done);
      return done;
    }
    if (doneItems++) return null;
    const stains = document.createElement('canvas'),
      c = document.createElement('canvas');
    stains.width = stains.height = COVER_CELLS;
    c.width = c.height = Math.ceil(CHUNK * q);
    const x = stains.getContext('2d')!,
      d = x.createImageData(COVER_CELLS, COVER_CELLS);
    const px = new Uint32Array(d.data.buffer);
    for (let i = 0; i < px.length; i++) px[i] = INK32[t.landCover[i]!]!;
    x.putImageData(d, 0, 0);
    const f = c.getContext('2d')!,
      [x0, z0] = corner(t.keyName),
      o = t.objects;
    f.imageSmoothingQuality = 'high';
    f.drawImage(stains, 0, 0, c.width, c.height);
    f.scale(q, q);
    f.translate(-x0, -z0);
    f.lineJoin = f.lineCap = 'round';
    o.rivers?.filter((r) => r.kind === 'river').forEach((r) => strokeLine(f, r.points, '#5f9dbb', 16));
    o.streets?.forEach((r) => strokeLine(f, r.points, '#c9ccc2', r.kind === 'service' ? 3 : 5));
    o.tracksList?.forEach((v) => {
      strokeLine(f, v.points, '#2d3230', 4);
      strokeLine(f, v.points, '#d8d8cf', 2, [7, 7]);
    });
    f.fillStyle = '#d0b7a4';
    o.buildings?.forEach((e) => {
      f.beginPath();
      e.footprint.forEach(([a, b], i) => (i ? f.lineTo(a, b) : f.moveTo(a, b)));
      f.fill();
    });
    flatPlanes.set(t.keyName, c);
    if (flatPlanes.size > 9) flatPlanes.delete(flatPlanes.keys().next().value!);
    return c;
  }
  const whole: number[][] = [];
  if (route.world)
    for (let s = 0; s <= route.world.lap + 8; s += 8) {
      const e = pointAt(route, s);
      whole.push([e.x, 0, e.z]);
    }
  const g = drawingArea.getContext('2d')!,
    R = drawingArea.width / 2;
  return {
    /** Fixed arrow, somewhat below the center to see more ahead. */
    draw(m: number) {
      const p = pointAt(route, m);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, R * 2, R * 2);
      g.save();
      g.beginPath();
      g.arc(R, R, R, 0, 7);
      g.clip();
      g.fillStyle = route.world ? '#0b0a24' : 'rgb(82,101,62)';
      g.fillRect(0, 0, R * 2, R * 2);
      const cy = R * 1.3;
      g.translate(R, cy);
      g.rotate(-p.heading);
      doneItems = 0;
      for (const t of world.near(p.x, p.z, VIEW_SPAN * 0.7)) {
        const [a, b] = corner(t.keyName),
          c = flatPlane(t);
        if (c) g.drawImage(c, Math.floor((a - p.x) * q), Math.floor((b - p.z) * q));
      }
      g.scale(q, q);
      g.translate(-p.x, -p.z);
      g.lineJoin = g.lineCap = 'round';
      const l: number[][] = [];
      for (let s = Math.max(0, m - 400); s <= Math.min(route.extent, m + 500); s += 8) {
        const e = pointAt(route, s);
        l.push([e.x, 0, e.z]);
      }
      if (route.world) {
        // The whole lap, faint, and what comes next in color: with levels that cross, the rest would confuse.
        const s0 = Math.max(0, m - 400);
        strokeLine(g, whole, '#3b3780', 6);
        for (let i = 1; i < l.length; i++) strokeLine(g, [l[i - 1]!, l[i]!], `hsl(${((s0 + i * 8) * 0.55) % 360} 95% 68%)`, 9);
      } else {
        strokeLine(g, l, '#1b2422', 13);
        strokeLine(g, l, '#f4f1e6', 8);
      }
      g.setTransform(1, 0, 0, 1, R, cy);
      const k = 11 * dpr;
      g.beginPath();
      g.moveTo(0, -k);
      g.lineTo(k * 0.72, k * 0.8);
      g.lineTo(0, k * 0.42);
      g.lineTo(-k * 0.72, k * 0.8);
      g.closePath();
      g.fillStyle = '#c9dd6a';
      g.strokeStyle = '#141b0a';
      g.lineWidth = 2.5 * dpr;
      g.stroke();
      g.fill();
      g.restore();
      const a = -p.heading - Math.PI / 2,
        r = R - 13 * dpr;
      g.font = `700 ${14 * dpr}px -apple-system, system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineWidth = 3 * dpr;
      g.strokeStyle = '#10181a';
      g.fillStyle = '#fff';
      g.strokeText('N', R + Math.cos(a) * r, R + Math.sin(a) * r);
      g.fillText('N', R + Math.cos(a) * r, R + Math.sin(a) * r);
    },
    emptyOut() {
      flatPlanes.clear();
    },
  };
}
