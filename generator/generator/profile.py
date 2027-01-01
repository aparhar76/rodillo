"""Road elevations and slope for the trainer."""

import numpy as np
from scipy import ndimage as ndi

from .road_trace import STEP, RoadTrace, _s

VISUAL_SMOOTHING, TRAINER_SMOOTHING = 40.0, 30.0  # m of smoothing
MU = 1.33e6  # profile stiffness: lets through half of a 210 m wave, like the pilot's 40 m Gaussian
CAP = 16.0  # %
BRIDGE_CLEARANCE = 5.3  # m between the lower roadway and the upper one
SELF_CLEARANCE = 4.6  # the same when the route passes over itself: both give way, and less, because it is ridden
RELEASE_DISTANCE = 110.0  # m of route on each side over which it lets go of the terrain
MAX_CHANGE = 0.8 / 10  # points per meter: half a point per second at 25 km/h
ALLEY_TYPES = {
    "pedestrian",
    "living_street",
    "service",
}  # they climb the hillside with 20% slopes: smoothed like a street, they sat a meter above the ground


def sample_grid(z, step, xy):
    """Bilinear. The row grows with y; node [f, c] is at (c·paso, f·paso)."""
    return ndi.map_coordinates(z, [xy[:, 1] / step, xy[:, 0] / step], order=1, mode="nearest")


def _smooth(v, sigma, step):
    """Gaussian with odd reflection: preserves elevation and slope at the ends."""
    n, k = len(v), min(len(v) - 1, int(4 * sigma / step))
    if k < 1:
        return v
    e = np.r_[2 * v[0] - v[k:0:-1], v, 2 * v[-1] - v[-2 : -k - 2 : -1]]
    return ndi.gaussian_filter1d(e, sigma / step)[k : k + n]


def crossings(ridden, others):
    """(the ridden one, the other, point) where they cross at different levels: one is a bridge or tunnel and they share no node."""
    from shapely import STRtree
    from shapely.geometry import LineString

    others = [b for b in others if len(b.points) > 1]
    if not others:
        return []
    polylines = [LineString(b.points) for b in others]
    kdtree, out = STRtree(polylines), []
    for a in ridden:
        la = LineString(a.points)
        for k in kdtree.query(la, predicate="intersects"):
            b = others[int(k)]
            if set(a.endpoints) & set(b.endpoints) - {0} or not (a.bridge or b.bridge or a.tunnel or b.tunnel):
                continue
            c = la.intersection(polylines[int(k)]).centroid
            out.append((a, b, np.array([c.x, c.y])))
    return out


def edge_elevations(z, step, t: RoadTrace, others=()) -> dict[int, np.ndarray]:
    """Elevation of each point of each edge, solved at once over the whole ridden network.

    Each point pulls toward the terrain and curvature is penalized, also when passing from one edge to another. Junctions are a single
    point, so the way out, the way back and crossing streets always agree. Where the terrain is not the road (bridges and
    tunnels) nothing pulls and the line runs straight.
    """
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    from scipy.sparse.linalg import spsolve

    grid_node: dict[int, int] = {}
    points, station_of, meta, weight, n = {}, {}, [], [], 0
    all, ridden = [*t.edges, *others], {a.id for a in t.edges}
    for a in all:
        s = _s(a.points)
        x = np.linspace(0, s[-1], max(3, int(round(s[-1] / STEP)) + 1))
        c = sample_grid(z, step, np.stack([np.interp(x, s, a.points[:, i]) for i in (0, 1)], 1)).astype(float)
        c = ndi.median_filter(c, min(15, len(c) | 1), mode="nearest")
        k = np.zeros(len(x), int)
        for j in range(len(x)):
            if j in (0, len(x) - 1):
                e = a.endpoints[1 if j else 0]
                if e in grid_node and e:
                    k[j] = grid_node[e]
                    continue
                grid_node[e] = n
            k[j] = n
            n += 1
            meta.append(0.0)
            weight.append(0.0)
        h = np.gradient(x)
        # Streets that are not ridden follow the terrain more closely and give way to the ridden one.
        w = (
            h * (0 if a.id in ridden else 1e-3)
            if a.bridge or a.tunnel
            else h
            if a.id in ridden
            else np.r_[h[0], h[1:-1] * (400 if a.kind in ALLEY_TYPES else 20), h[-1]]
        )
        for j, i in enumerate(k):
            meta[i] += w[j] * c[j]
            weight[i] += w[j]
        points[a.id], station_of[a.id] = k, (x, s, a.bridge or a.tunnel)
    # The abutments of a short bridge are not terrain either: 10 m on each side without pull.
    at_node: dict[int, list] = {}
    for b in all:
        for f in (0, 1):
            at_node.setdefault(b.endpoints[f], []).append((b, f))
    for a in all:
        if station_of[a.id][2]:
            for e in set(a.endpoints):
                for b, f in at_node[e]:
                    if b.id != a.id:
                        q = points[b.id][::-1] if f else points[b.id]
                        # A short street between bridges would be left with no support at all: those not ridden only loosen.
                        k = 0.0 if b.id in ridden else 0.02
                        for i in q[:6]:
                            meta[i] *= k
                            weight[i] *= k
    rows, cols, vals = [], [], []

    def curve(i, a, b):
        if len(set(i)) < 3:
            return
        a, b = max(a, 0.25), max(b, 0.25)  # some edges are centimeters long: they also have to join their two sides
        g = 1 / np.sqrt((a + b) / 2)
        rows.extend([len(rows) // 3] * 3)
        cols.extend(i)
        vals.extend((g / a, -g * (1 / a + 1 / b), g / b))

    for a in all:
        k, x = points[a.id], station_of[a.id][0]
        for j in range(1, len(k) - 1):
            curve((k[j - 1], k[j], k[j + 1]), x[j] - x[j - 1], x[j + 1] - x[j])
    for (k0, d0), (k1, d1) in zip(t.steps, t.steps[1:]):
        p, q = (points[k0] if d0 else points[k0][::-1]), (points[k1] if d1 else points[k1][::-1])
        if p[-1] == q[0]:
            curve((p[-2], p[-1], q[1]), station_of[k0][0][1], station_of[k1][0][1])
    # A bridge resting only on other bridges has nothing to pull from: at least keep it from blowing up.
    flat_links = [
        (i, j, x)
        for a in all
        if station_of[a.id][2]
        for i, j, x in zip(points[a.id], points[a.id][1:], np.diff(station_of[a.id][0]))
        if i != j
    ]
    L = coo_matrix(
        (
            [v for _, _, x in flat_links for v in (1 / max(x, 0.25) ** 0.5, -1 / max(x, 0.25) ** 0.5)],
            ([f for f in range(len(flat_links)) for _ in (0, 1)], [q for i, j, _ in flat_links for q in (i, j)]),
        ),
        (max(1, len(flat_links)), n),
    ).tocsr()
    C = coo_matrix((vals, (rows, cols)), (len(rows) // 3, n)).tocsr()

    def solve_profile(meta, weight):
        A = MU * (C.T @ C) + 60 * (L.T @ L) + coo_matrix((np.array(weight) + 1e-7, (range(n), range(n))), (n, n)).tocsr()
        average = np.sum(meta) / max(np.sum(weight), 1e-9)
        return spsolve(A.tocsc(), np.array(meta) + 1e-7 * average)

    y = solve_profile(meta, weight)
    # The terrain model does not tell a bridge deck from what passes underneath: where they cross without touching, they are separated. The
    # street that is not ridden gives way.
    line = {a.id: np.stack([np.interp(station_of[a.id][0], station_of[a.id][1], a.points[:, i]) for i in (0, 1)], 1) for a in all}
    moved = False
    for a, b, p in crossings(t.edges, others):
        i, j = (int(np.hypot(*(line[q.id] - p).T).argmin()) for q in (a, b))
        on_top = b.bridge or (a.tunnel and not b.tunnel)
        wants = y[points[a.id][i]] + (BRIDGE_CLEARANCE if on_top else -BRIDGE_CLEARANCE)
        if (y[points[b.id][j]] - wants) * (1 if on_top else -1) >= 0:
            continue
        x, k = station_of[b.id][0], points[b.id]
        for q, d in zip(k, np.abs(x - x[j])):
            f = min(1.0, d / 90) ** 2  # lets go of the terrain at the sides, so it ramps down or up
            meta[q], weight[q] = (wants * 200, 200.0) if d < 9 else (meta[q] * f, weight[q] * f)
        moved = True
    street_net = None
    for a, b, p in crossings(t.edges, t.edges):
        if a.id > b.id:
            continue
        i, j = (points[q.id][int(np.hypot(*(line[q.id] - p).T).argmin())] for q in (a, b))
        level = [bool(q.bridge) - bool(q.tunnel) for q in (a, b)]  # the map says so; otherwise, the terrain
        high, low_part = (i, j) if (level[0], y[i]) > (level[1], y[j]) else (j, i)
        missing = SELF_CLEARANCE - (y[high] - y[low_part])
        if missing <= 0:
            continue
        if street_net is None:
            tr = [
                (m, n_, max(x, 0.01))
                for q in t.edges
                for m, n_, x in zip(points[q.id], points[q.id][1:], np.diff(station_of[q.id][0]))
                if m != n_
            ]
            street_net = coo_matrix(([x for _, _, x in tr], ([m for m, _, _ in tr], [m for _, m, _ in tr])), (n, n)).tocsr()
        d = dijkstra(street_net, directed=False, indices=[high, low_part], limit=RELEASE_DISTANCE)
        for k in np.flatnonzero(np.isfinite(d).any(0)):  # each point, with the level nearest to it by road
            f = min(1.0, d[:, k].min() / RELEASE_DISTANCE) ** 2
            meta[k], weight[k] = meta[k] * f, weight[k] * f
        for k, wants in ((high, y[high] + missing / 2), (low_part, y[low_part] - missing / 2)):
            meta[k], weight[k] = wants * 2000, 2000.0
        moved = True
    if moved:
        y = solve_profile(meta, weight)
    return {k: np.interp(station_of[k][1], station_of[k][0], y[i]) for k, i in points.items()}


def lay_down(z, step, streets, elevations, on_top=0.15):
    """A lane climbing beside the route goes over the ground already leveled for it: at its old elevation it sat raised on a mound of asphalt.
    `z`: the terrain with the route bedded in. Only lowers, and changes `elevations`."""
    for a in streets:
        if a.kind in ALLEY_TYPES and not (a.bridge or a.tunnel) and a.id in elevations:
            c = elevations[a.id]
            elevations[a.id] = np.minimum(c, sample_grid(z, step, a.points) + on_top)


def profile(z, step, t: RoadTrace, elevations) -> np.ndarray:
    """Visual elevation of each centerline point."""
    y = np.full(len(t.centerline), np.nan)
    for k in set(t.axis_type.tolist()):
        i = np.flatnonzero(t.axis_type == k)
        if k < 0:
            y[i] = sample_grid(z, step, t.centerline[i])
            continue
        p, s = t.edges[k].points, _s(t.edges[k].points)
        # Projection onto the edge itself: nearest segment.
        from scipy.spatial import cKDTree

        j = np.clip(cKDTree(p).query(t.centerline[i])[1], 1, len(p) - 2) if len(p) > 2 else np.zeros(len(i), int)
        a, b = (p[j - 1], p[j + 1]) if len(p) > 2 else (p[[0] * len(i)], p[[1] * len(i)])
        sa, sb = (s[j - 1], s[j + 1]) if len(p) > 2 else (s[[0] * len(i)], s[[1] * len(i)])
        v = b - a
        u = np.clip(((t.centerline[i] - a) * v).sum(1) / np.maximum((v**2).sum(1), 1e-9), 0, 1)
        y[i] = np.interp(sa + u * (sb - sa), s, elevations[k])
    ensure_clear = t.axis_type < 0
    if ensure_clear.any():
        # The unmapped track is smoothed and enters and leaves at the road elevation.
        ini = np.flatnonzero(np.diff(np.r_[False, ensure_clear, False].astype(int)) == 1)
        finale = np.flatnonzero(np.diff(np.r_[False, ensure_clear, False].astype(int)) == -1)
        for a, b in zip(ini, finale):
            v = _smooth(ndi.median_filter(y[a:b], 15, mode="nearest"), VISUAL_SMOOTHING, STEP)
            gives = y[a - 1] - v[0] if a else 0
            db = y[b] - v[-1] if b < len(y) else 0
            y[a:b] = v + np.linspace(gives, db, b - a)
    return y


def trainer_slope(elevation: np.ndarray, step: float = STEP) -> np.ndarray:
    """In %, smoother than the terrain: the waves of the 5 m model would be jerks on the trainer."""
    p = np.clip(np.gradient(_smooth(np.asarray(elevation, float), TRAINER_SMOOTHING, step), step) * 100, -CAP, CAP)
    # Limit on change in both directions, without shifting the slopes earlier or later.
    c = MAX_CHANGE * step
    x = np.arange(len(p)) * c
    climbs = np.minimum(np.minimum.accumulate(p - x) + x, np.minimum.accumulate((p + x)[::-1])[::-1] - x)
    descends = np.maximum(np.maximum.accumulate(p + x) - x, np.maximum.accumulate((p - x)[::-1])[::-1] + x)
    return np.clip((climbs + descends) / 2, -CAP, CAP)


def climb(elevation) -> float:
    """Positive elevation gain ignoring waves under 1 m."""
    total, low_part, high = 0.0, elevation[0], elevation[0]
    for y in elevation:
        if y > high:
            high = y
        elif high - y > 1:
            total += max(0.0, high - low_part)
            low_part = high = y
        if y < low_part:
            total += max(0.0, high - low_part) if high - low_part > 1 else 0
            low_part = high = y
    return float(total + max(0.0, high - low_part))
