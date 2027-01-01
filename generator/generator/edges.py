"""Real walls, parapets, guardrails, railings and fences beside the roadway, measured in the PNOA-LiDAR point cloud (3rd coverage, IGN).

The 1 x 1 km sheets are downloaded by hand from the CNIG Download Center (it has a reCAPTCHA: a person requests them) and left in `data/cache/lidar3/`. Without them, the route comes out with the
usual rules. Checked against the orthophoto and against the walls in the regional 1:5,000 map.
"""

import re
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

from .sources import CACHE, change_crs

FOLDER = CACHE / "lidar3"
PAGE_URL = "https://centrodedescargas.cnig.es/CentroDescargas/lidar-tercera-cobertura"
NEAR = 16.0  # m of centerline kept from each sheet
DU, K = 0.25, 32  # the band checked on each side: from 1.25 m inside the edge to 6.75 m outside
NOTHING, WALL, GUARDRAIL, RAILING, FENCE, RETAINING = "", "m", "q", "b", "v", "c"
MINIMUM, GAP, MAX_SOLO_GAP = (
    8,
    8,
    12,
)  # m: nothing shorter is accepted, and a smaller gap (a tree above) is skipped; nothing isolated under `MAX_SOLO_GAP`


def _name(f):
    """(km east, km north of the top edge, UTM zone), as the IGN names them."""
    m = re.search(r"(\d{3})[-_](\d{4})[-_]H(30|31)", Path(f).name)
    return (int(m[1]), int(m[2]), int(m[3])) if m else None


def leaves(q, zone=30, margin=12):
    """Those the journey runs over. `q`, in the UTM zone of the sheets."""
    return {
        (int(x // 1000), int(y // 1000) + 1, zone)
        for dx in (-margin, margin)
        for dy in (-margin, margin)
        for x, y in np.asarray(q)[:, :2] + [dx, dy]
    }


def _zone(q, exists):
    """The one whose sheets cover more of the journey. If they are even, the one the journey is in: 31 east of Greenwich."""
    own = 31 if change_crs(q[30].mean(0)[None], 25830, 4326)[0, 0] >= 0 else 30
    covered = {z: sum((int(x // 1000), int(y // 1000) + 1, z) in exists for x, y in p) for z, p in q.items()}
    return max(covered, key=lambda z: (covered[z], z == own))


def read(q, folder: Path = FOLDER, progress=lambda i, n: None):
    """Points less than `NEAR` from the journey, and missing sheets. `q`: the centerline every few meters, in EPSG:25830."""
    exists = (
        {n: f for f in sorted(Path(folder).glob("*")) if f.suffix.lower() == ".laz" and (n := _name(f))} if Path(folder).exists() else {}
    )
    by_zone = {z: change_crs(np.asarray(q)[:, :2], 25830, 25800 + z) for z in (30, 31)}
    zone = _zone(by_zone, set(exists))
    q, wants, portions = by_zone[zone], leaves(by_zone[zone], zone), []
    for k, n in enumerate(available := sorted(wants & set(exists))):
        progress(k, len(available))
        import laspy

        l = laspy.read(exists[n])
        x, y = np.asarray(l.x), np.asarray(l.y)
        e = q[((q > [n[0] * 1000 - 40, n[1] * 1000 - 1040]) & (q < [n[0] * 1000 + 1040, n[1] * 1000 + 40])).all(1)]
        key_name = lambda a, b: (np.floor(a / NEAR).astype("int64") << 32) + np.floor(b / NEAR).astype("int64")
        good_ones = np.unique(np.concatenate([key_name(e[:, 0] + i * NEAR, e[:, 1] + j * NEAR) for i in (-1, 0, 1) for j in (-1, 0, 1)]))
        s = np.flatnonzero(np.isin(key_name(x, y), good_ones))
        s = s[np.isfinite(cKDTree(e).query(np.c_[x[s], y[s]], distance_upper_bound=NEAR)[0])]
        red, go_to = np.asarray(l.red)[s].astype(float), np.asarray(l.nir)[s].astype(float)
        portions.append(
            (
                np.c_[change_crs(np.c_[x[s], y[s]], 25800 + zone, 25830), np.asarray(l.z)[s]],
                np.asarray(l.classification)[s],
                np.asarray(l.number_of_returns)[s] > 1,
                np.where(red + go_to > 0, (go_to - red) / np.maximum(red + go_to, 1), np.nan),
            )
        )
    laser = dict(zip(("p", "category", "echoes", "green"), (np.concatenate(c) for c in zip(*portions)))) if portions else None
    if laser is not None:
        laser["kdtree"] = cKDTree(laser["p"][:, :2])
    return laser, sorted(wants - set(exists))


def move(laser, o):
    """The same points, with the route origin."""
    p = laser["p"] - np.r_[o, 0.0]
    return {**laser, "p": p, "kdtree": cKDTree(p[:, :2])}


def _runs(m):
    d = np.diff(np.r_[0, np.asarray(m).astype(int), 0])
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)))


def _rolling_median(x, v):
    """Moving median that skips gaps."""
    import warnings

    r = v // 2
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return np.nanmedian(np.lib.stride_tricks.sliding_window_view(np.pad(x.astype(float), r, constant_values=np.nan), 2 * r + 1), 1)


def _rolling_mean(i, value, which_ones, n, v):
    """Per-meter moving mean of a point property."""
    s, c = (
        ndi.uniform_filter1d(np.bincount(i[which_ones], w, n).astype(float), v, mode="constant")
        for w in (value[which_ones].astype(float), None)
    )
    return np.where(c > 1e-9, s / np.maximum(c, 1e-9), np.nan)


def normals(p):
    t = np.gradient(p[:, :2], axis=0)
    t /= np.maximum(np.hypot(*t.T), 1e-6)[:, None]
    return t, np.stack([t[:, 1], -t[:, 0]], 1)  # right of the direction of travel, with y north


def unroll(p, middle, laser):
    """The street straightened out: for each point, its meter, how far it is from the centerline (right positive) and its height above the measured roadway."""
    n = len(p)
    if n < MINIMUM + 4:
        return None
    t, right = normals(p)
    near = laser["kdtree"].query_ball_point(p[::6, :2], 14)
    j = np.unique(np.concatenate([np.asarray(c, int) for c in near]))
    if len(j) < 20 * n:
        return None
    q = laser["p"][j]
    i = cKDTree(p[:, :2]).query(q[:, :2])[1]
    w = q[:, :2] - p[i, :2]
    ok = np.abs((w * t[i]).sum(1)) < 1.2  # beyond the ends it no longer belongs to this street
    j, i, u, h = j[ok], i[ok], (w * right[i]).sum(1)[ok], q[ok, 2] - p[i[ok], 2]
    # Laser is compared with laser: the model elevation is smoothed and can be off by half a meter.
    g = np.isin(laser["category"][j], (2, 12)) & (np.abs(u) < middle - 0.3)
    o = np.argsort(i[g])
    ii, hh = i[g][o], h[g][o]
    s = np.arange(0, n, 4)
    m = np.array([np.percentile(v, 40) if len(v := hh[np.searchsorted(ii, a - 2) : np.searchsorted(ii, a + 3)]) > 5 else np.nan for a in s])
    if np.isfinite(m).sum() < 2:
        return None
    f = np.isfinite(m)
    m = np.interp(np.arange(n), s[f], ndi.median_filter(m[f], 5, mode="nearest"))
    return {"n": n, "middle": middle, "i": i, "u": u, "h": h - m[i], "echoes": laser["echoes"][j], "green": laser["green"][j]}


def _best_path(score_matrix):
    """The line that gathers the most high points from end to end, or none where there is none (dynamic programming)."""
    n = len(score_matrix)
    best, total_count = np.full((n, K + 1), -1e9), np.zeros((n, K + 1), int)
    best[0, K] = 0
    for t in range(1, n):
        a = best[t - 1]
        v = np.r_[-1e9, a[:K], -1e9]
        op = np.stack([v[:-2] - 0.12, v[1:-1], v[2:] - 0.12])
        k = op.argmax(0)
        goes_on, born_from = op[k, np.arange(K)], a[K] - 3
        total_count[t, :K] = np.where(goes_on >= born_from, np.arange(K) + k - 1, K)
        best[t, :K] = np.maximum(goes_on, born_from) + score_matrix[t]
        x = int(a[:K].argmax())
        total_count[t, K], best[t, K] = (K, a[K]) if a[K] >= a[x] else (x, a[x])
    c, out = int(best[-1].argmax()), np.full(n, K)
    for t in range(n - 1, -1, -1):
        out[t] = c
        c = total_count[t, c]
    return out


def _clean(kind, minimum=MINIMUM):
    for v in set(kind[kind != NOTHING]):
        for a, b in _runs(kind == v):
            if b - a < minimum:
                kind[a:b] = NOTHING
    return kind


def _merge_runs(kind, en, u, intervals):
    """A real barrier is not cut because a tree covers it, nor does it change class every ten meters."""
    chunks = sorted((a, b, str(v)) for v in set(kind[kind != NOTHING]) for a, b in _runs(kind == v))
    for (a, b, v), (c, e, w) in zip(chunks, chunks[1:]):
        is_loose = RETAINING not in (v, w)
        # With nothing measured in between, only a short gap; a longer one if the line is still there even if it is unclear what it is.
        if 0 < c - b <= (GAP if v == w else 0) or (is_loose and 0 < c - b <= 25 and en[b:c].all()):
            if abs(u[b - 1] - u[c]) < 0.8 or en[b:c].all():
                m = (b + c) // 2
                kind[b:m], kind[m:c] = v, w
                for series_item in intervals:
                    series_item[b:c] = np.linspace(series_item[b - 1], series_item[c], c - b + 2)[1:-1]
    metal = np.isin(kind, (GUARDRAIL, RAILING, FENCE))
    for a, b in _runs(metal):
        class_ids, how_many = np.unique(kind[a:b], return_counts=True)
        for v in class_ids:
            for c, e in _runs((kind == v) & metal):
                if a <= c < b and e - c < 40:
                    kind[c:e] = class_ids[how_many.argmax()]


def side(d, sign_of):
    """Per meter of one side: type, distance to the centerline, foot above the roadway and height."""
    n, inside = d["n"], d["middle"] - 1.25
    k = np.floor((d["u"] * sign_of - inside) / DU).astype(int)
    ok = (k >= 0) & (k < K)
    k, i, h, echoes, green = k[ok], d["i"][ok], d["h"][ok], d["echoes"][ok], d["green"][ok]
    ground = np.full((n, K), 99.0)
    np.minimum.at(ground, (i, k), h)
    ground = ndi.median_filter(ndi.minimum_filter(ground, (5, 3)), (7, 1))
    # The foot is the ground on the roadway side. What is behind may be much higher or lower.
    foot = np.clip(np.stack([ground[:, max(0, x - 5) : max(1, x - 1)].min(1) for x in range(K)], 1), -1.2, 1.2)
    r = h - foot[i, k]
    high = (r > 0.35) & (r < 2.6)
    exists = np.zeros((n, K))
    exists[i[high], k[high]] = 1
    near = ndi.maximum_filter(exists, (3, 1))
    near = np.maximum(near, 0.8 * ndi.maximum_filter(near, (1, 3)))
    before = ndi.uniform_filter1d(exists, 5, axis=0)
    ahead = np.stack([before[:, max(0, x - 5) : max(1, x - 2)].mean(1) for x in range(K)], 1)  # nothing between the roadway and it
    goes = _best_path(near - 0.55 - 1.2 * ahead)
    en = goes < K
    kind = np.full(n, NOTHING, dtype="<U1")
    if not en.any():
        return {"kind": kind, "u": np.zeros(n), "foot": np.zeros(n), "high": np.zeros(n)}
    x = np.where(en, goes, 0)
    dk, sel = k - x[i], en[i]

    def pc(which_ones, q):
        o = np.argsort(i[which_ones])
        a, b = i[which_ones][o], r[which_ones][o]
        e, f = np.searchsorted(a, np.arange(n) - 3), np.searchsorted(a, np.arange(n) + 4)
        return _rolling_median(np.where(en, [np.percentile(b[s:t], q) if t > s else np.nan for s, t in zip(e, f)], np.nan), 9)

    def how_many(which_ones, v=7):
        return _rolling_median(np.where(en, ndi.uniform_filter1d(np.bincount(i[which_ones], minlength=n).astype(float), v), np.nan), 9)

    own_points = sel & (np.abs(dk) <= 1) & high
    top, ground_floors, starts_up = pc(own_points, 80), pc(own_points, 30), pc(sel & (dk >= 0) & (dk <= 1) & (r > 0) & (r < 4), 60)
    above = pc(sel & (dk >= 5) & (dk <= 7) & (r < 6), 50)
    after = _rolling_median(
        np.array([ground[t, min(K - 1, x[t] + 3) : min(K, x[t] + 7)].min() - foot[t, x[t]] if en[t] else np.nan for t in range(n)]), 9
    )
    own_items, behind_of, canopies = (
        how_many(own_points),
        how_many(sel & (dk >= 3) & (dk <= 6) & high),
        how_many(sel & (np.abs(dk) <= 2) & (r > 3) & (r < 9)),
    )
    with_it = np.isfinite(green)
    sheet, multiple = _rolling_mean(i, np.nan_to_num(green), own_points & with_it, n, 25), _rolling_mean(i, echoes, own_points, n, 25)
    hard = ~(sheet > 0.06)  # a hedge or a brushy hillside
    falls = after < -0.6  # with a drop behind, what shows is the barrier even if brush touches it
    with np.errstate(invalid="ignore"):
        # Free-standing: thin with nothing tall behind. A parked car or a hedge is wide.
        detached = (
            en
            & (hard | (falls & (sheet < 0.2)))
            & (after < 0.45)
            & (top > 0.45)
            & (top < 2.1)
            & ((behind_of / np.maximum(own_items, 0.3) < 0.6) | falls)
            & (canopies < 3)
        )
        # Retaining: the ground behind stays high and rises sharply. A slope starts gradually.
        holds_up = (
            en & hard & (after >= 0.55) & (starts_up > 0.55) & (starts_up >= 0.6 * np.minimum(after, 2.2)) & ~(starts_up < 0.6 * above)
        )
        t25 = _rolling_median(np.where(detached, top, np.nan), 25)
        # A pulse that hits a tube or a mesh carries on and returns more echoes; on a wall, just one.
        # A wall ends at the same height all along; a hood, windshield and roof do not.
        car = (multiple < 0.33) & (top > 1.2) & (ground_floors < 0.8 * top)
        category = np.where(
            car, NOTHING, np.where(multiple < 0.33, WALL, np.where(t25 < 0.95, GUARDRAIL, np.where(t25 < 1.45, RAILING, FENCE)))
        )
    category = np.where(holds_up, RETAINING, np.where(detached, category, NOTHING))
    vote_counts = np.stack(
        [
            ndi.uniform_filter1d((category == v).astype(float), 9, mode="nearest")
            for v in (NOTHING, WALL, GUARDRAIL, RAILING, FENCE, RETAINING)
        ]
    )
    kind = np.array([NOTHING, WALL, GUARDRAIL, RAILING, FENCE, RETAINING])[vote_counts.argmax(0)]
    kind = _clean(np.where(en, kind, NOTHING))
    u = x * DU + inside + DU / 2
    support = foot[np.arange(n), x]
    cover = np.where(kind == RETAINING, np.clip(np.fmax(after, starts_up), 0.6, 4.0), top)
    _merge_runs(kind, en, u, (u, support, cover))
    for a, b in _runs(kind != NOTHING):
        for series_item, s in ((u, 2.5), (support, 4), (cover, 4)):
            v = series_item[a:b]
            v = np.interp(np.arange(b - a), np.flatnonzero(np.isfinite(v)), v[np.isfinite(v)]) if np.isfinite(v).any() else np.ones(b - a)
            series_item[a:b] = ndi.gaussian_filter1d(v, s, mode="nearest")
    return {"kind": kind, "u": u, "foot": support, "high": np.nan_to_num(cover)}


def measure(p, width, laser):
    """{1: right, -1: left} of a street with centerline `p` (x, y, elevation) every meter, or None if the laser does not cover it."""
    d = unroll(p, width / 2, laser)
    return None if d is None else {s: side(d, s) for s in (1, -1)}


def chunks(p, width, laser, sup=None, houses=None, ground=None):
    """What was measured beside a street, ready to draw: [(sign, type, points with foot elevation and height)], always with the roadway on
    the left, and per side how far from the edge each meter is (infinity, nothing). None if the laser does not cover it.

    `sup`: asphalt surface; `houses`: tree of their footprints (shapely); `ground`: terrain elevation at a point.
    """
    m = measure(p, width, laser)
    if m is None:
        return None
    out, push_away, n = [], {}, normals(p)[1]
    for sign_of, l in m.items():
        u = np.maximum(l["u"], width / 2 + 0.2)  # the model street may be several centimeters wider: nothing intrudes on the lane
        q = p[:, :2] + n * sign_of * u[:, None]
        valid = l["kind"] != NOTHING
        if sup is not None:
            valid &= ~sup.inside(q + n * sign_of * 0.15)  # another street carries on there
        if houses is not None:
            import shapely

            point, _ = houses.query(shapely.points(q), predicate="dwithin", distance=0.7)
            valid[point] = False  # that was the facade
        beside = ndi.binary_closing(np.pad(valid, 12), np.ones(11))[12:-12]
        for a, b in _runs(beside):
            if b - a < MAX_SOLO_GAP:
                valid[a:b] = False
        push_away[sign_of] = np.where(valid, u - width / 2, np.inf)
        foot = p[:, 2] + l["foot"]
        if ground is not None:  # the model terrain is coarser: do not let it swallow this
            t = ground(q)
            foot = np.where(l["kind"] == RETAINING, foot, np.maximum(foot, np.minimum(t, foot + 0.8)))
            # Nor left floating: a wall reaches the ground and keeps its top.
            missing = np.where(np.isin(l["kind"], (WALL, RETAINING)), np.clip(foot - t, 0, 2.5), 0)
            foot, l["high"] = foot - missing, l["high"] + missing
        for v in (WALL, GUARDRAIL, RAILING, FENCE, RETAINING):
            for a, b in _runs(valid & (l["kind"] == v)):
                if b - a < 6:
                    push_away[sign_of][a:b] = np.inf
                    continue
                k = np.unique(np.r_[np.arange(a, b, 2), b - 1])
                out.append((sign_of, str(v), np.c_[q[k], foot[k], l["high"][k]][::sign_of]))
    return out, push_away


def lower_terrain(z, step, parts):
    """The 5 m terrain model starts rising before the wall that holds the hillside and would leave it hanging: up to its foot, the ground stays at the foot elevation."""
    z = z.copy()
    for _, kind, q in parts:
        if kind != RETAINING or len(q) < 2:
            continue
        t, outside = normals(q)  # the roadway is on the left
        c0, f0 = np.maximum(0, (q[:, :2].min(0) - 8) // step).astype(int)
        c1, f1 = ((q[:, :2].max(0) + 8) // step).astype(int) + 2
        f, c = np.mgrid[f0 : min(f1, z.shape[0]), c0 : min(c1, z.shape[1])]
        grid_node = np.c_[c.ravel(), f.ravel()] * step
        i = cKDTree(q[:, :2]).query(grid_node)[1]
        w = grid_node - q[i, :2]
        lat = (w * outside[i]).sum(1)
        # A node behind also drops: the slope starts at the wall, and its height hides it.
        k = np.flatnonzero((lat > -7) & (lat < 0.5 * step) & (np.abs((w * t[i]).sum(1)) < 3))
        z[f.ravel()[k], c.ravel()[k]] = np.minimum(z[f.ravel()[k], c.ravel()[k]], q[i[k], 2] - 0.05)
    return z


def push_aside(p, parts, open_slot=2.5):
    """The centerline of a track, moved just enough not to run over a wall or fence that the laser does place well: the map sometimes draws it two meters
    closer to the road. `p`: x, y, elevation."""
    if not parts or len(p) < 3:
        return p
    q = np.concatenate([v for _, _, v in parts])
    outside = np.concatenate([normals(v)[1] if len(v) > 1 else np.zeros((len(v), 2)) for _, _, v in parts])
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(p[:, :2], axis=0).T))]
    x = np.linspace(0, s[-1], max(3, int(s[-1] / 2) + 1))
    r = np.stack([np.interp(x, s, p[:, k]) for k in range(p.shape[1])], 1)
    d, i = cKDTree(q[:, :2]).query(r[:, :2])
    w = r[:, :2] - q[i, :2]
    lat = (w * outside[i]).sum(1)
    n = normals(r)[1]
    is_parallel = np.abs((n * outside[i]).sum(1)) > 0.8  # a track crossing the street is left alone
    near = is_parallel & (d < 4) & (lat > -open_slot) & (lat < open_slot)
    if not near.any():
        return p
    missing = np.where(near, open_slot - lat, 0) * np.sign((n * outside[i]).sum(1))
    # A smooth curve: first the surrounding maximum, then the mean.
    for g in (1, -1):
        k = np.maximum(0, missing * g)
        if k.any():
            r[:, :2] += n * (g * ndi.gaussian_filter1d(ndi.maximum_filter1d(k, 21, mode="nearest"), 6, mode="nearest"))[:, None]
    return r


def push_tracks_aside(rail_lines, parts):
    """`push_aside` on all of them, and segments that shared an end keep sharing it."""
    tips = {}
    for v in rail_lines.values():
        if not (v["tunnel"] or v["bridge"]):
            v["p"] = push_aside(v["p"], parts)
        for n, k in zip(v["graph_nodes"], (0, -1)):
            tips.setdefault(n, []).append((v, k))
    for joints in tips.values():
        middle = np.mean([v["p"][k, :2] for v, k in joints], 0)
        for v, k in joints:
            missing = middle - v["p"][k, :2]
            if np.hypot(*missing) > 1e-3:
                d = np.hypot(*(v["p"][:, :2] - v["p"][k, :2]).T)
                v["p"] = v["p"].copy()
                v["p"][:, :2] += missing * np.clip(1 - d / 40, 0, 1)[:, None]
