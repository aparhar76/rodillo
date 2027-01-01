"""Cuts the scenery into chunks and puts everything into a .route file, with its report and preview."""

import io
import json

import numpy as np
import shapely
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

from . import edges, street, container, buildings, species, railway, street_furniture
from .asphalt import WaterSheet, Surface
from .sources import ATTRIBUTION
from .profile import sample_grid, climb, trainer_slope
from .terrain import BUILT_UP
from .road_trace import STEP, _s

SIDE, NEAR, Z_STEP, COVER_STEP, SHADOW_STEP, BACKDROP_STEP, CANOPY_STEP = 500, 1500, 5, 2.5, 5, 100, 5
CAR_HIGHWAYS = {
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "residential",
    "living_street",
    "service",
    "pedestrian",
}
PATH_TYPES = {"track", "path", "footway", "cycleway"}
VERSION = 4
Z_MARGIN = 5  # neighbor nodes on each side: without them the lighting would leave a seam between chunks


class RouteError(Exception):
    """Failure that is shown to the person as is."""


# ---------- lines ----------


def resample_line(p, step):
    """p: n x k, with x, y in the first two columns."""
    s = _s(p[:, :2])
    n = max(2, int(np.ceil(s[-1] / step)) + 1)
    x = np.linspace(0, s[-1], n)
    return np.stack([np.interp(x, s, p[:, i]) for i in range(p.shape[1])], 1)


def cut_at(p, side=SIDE, codes=None):
    """Splits a line at the grid edges: [(cell, points)]. The edge point goes on both sides. From column `codes` on they are not
    measurements but codes: the edge point takes that of the nearest end."""
    out, current, cell = [], [p[0]], None
    for a, b in zip(p, p[1:]):
        cuts = {0.0, 1.0}
        for i in (0, 1):
            lo, hi = sorted((a[i], b[i]))
            for v in np.arange(np.ceil(lo / side) * side, hi, side):
                if lo < v < hi:
                    cuts.add(float((v - a[i]) / (b[i] - a[i])))
        cuts = sorted(cuts)
        for u, w in zip(cuts, cuts[1:]):
            q0, q1 = a + (b - a) * u, a + (b - a) * w
            if codes is not None:
                q0[codes:], q1[codes:] = ((a if x < 0.5 else b)[codes:] for x in (u, w))
            m = (q0 + q1) / 2
            c = (int(m[0] // side), int(m[1] // side))
            if cell is None:
                cell = c
            if c != cell:
                out.append((cell, np.array(current)))
                current, cell = [q0], c
            current.append(q1)
    out.append((cell, np.array(current)))
    return [(c, q) for c, q in out if len(q) > 1]


def runs_of(paint_mask):
    """[(from, to)] of each run of true values."""
    d = np.diff(np.r_[0, paint_mask.astype(int), 0])
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)))


def parapets_of(p, to_axis, sup, other_ones=None, high=1.5):
    """(right, left) of a bridge: 2 where it has a railing, 0 where a street continues.

    Two adjoining decks are one, and where the bridge reaches land the street continues. What crosses underneath does not count. The centerline of a
    side street starts on that of the main one, so without this its railing would cut the roadway. `high`: height difference up to which the
    other deck counts.
    """
    t = np.gradient(p[:, :2], axis=0)
    t /= np.maximum(np.hypot(*t.T), 1e-6)[:, None]
    out = []
    for g in (1, -1):
        q = p[:, :2] + np.stack([t[:, 1], -t[:, 0]], 1) * g * to_axis
        x = sup.inside(q) & (np.abs(sup.elevation(q) - p[:, 2]) < 1.5) if sup.kdtree is not None else np.zeros(len(q), bool)
        if other_ones is not None and len(other_ones):
            e, m = cKDTree(other_ones[:, :2]).query(q)
            x |= (e < 2.4) & (np.abs(other_ones[m, 2] - p[:, 2]) < high)
        out.append("".join("0" if v else "2" for v in x))
    return out


SIDEWAYS = 2.5  # m from the centerline within which what the map says about each side is recorded


def _tag_number(t, k):
    try:
        return float(str(t.get(k, "")).split()[0])
    except (ValueError, IndexError):
        return None


def said(osm_elements, to_meters, category):
    """What the map says about each side of the streets regarding sidewalks (`sidewalk`) or parking (`parking`): points to one side of the centerline and
    whether there is one or not. That way it does not matter which way the street is drawn or ridden."""
    yes = {"sidewalk": ("yes",), "parking": ("lane", "street_side", "on_kerb", "half_on_kerb", "yes")}[category]
    pts, exists = [], []
    for e in osm_elements:
        t = e.get("tags", {})
        if e["type"] != "way" or "highway" not in t or len(e.get("geometry", [])) < 2:
            continue
        everything = t.get(category) if category == "sidewalk" else None
        both_sides = t.get(f"{category}:both")
        for side, g in (("right", 1), ("left", -1)):
            v = t.get(f"{category}:{side}", both_sides)
            if v is None and everything in ("both", "left", "right", "no", "none"):
                v = "yes" if everything in ("both", side) else "no"
            if (
                v is None
                and category == "sidewalk"
                and t["highway"] in ("residential", "living_street")
                and ((_tag_number(t, "maxspeed") or 99) <= 30 or (_tag_number(t, "lanes") or 1) >= 2)
            ):
                v = "yes"  # a 30 km/h or two-lane town street, even if nobody has mapped the sidewalk
            if v is None or v == "separate":
                continue
            q = resample_line(to_meters(e["geometry"]), 3)
            d = np.gradient(q, axis=0)
            d /= np.maximum(np.hypot(*d.T), 1e-6)[:, None]
            pts.append(q + np.stack([d[:, 1], -d[:, 0]], 1) * g * SIDEWAYS)
            exists += [v in yes] * len(q)
    return (cKDTree(np.concatenate(pts)), np.array(exists)) if pts else None


def value_along(map_view, p, n):
    """1 the map says yes, 0 no, -1 it says nothing. `n`: normal toward the side being asked about."""
    if map_view is None:
        return np.full(len(p), -1)
    d, i = map_view[0].query(p[:, :2] + n * SIDEWAYS)
    return np.where(d < 2.2, map_view[1][i].astype(int), -1)


def sides(p, z, step, houses: cKDTree | None, streets: cKDTree | None, walls: cKDTree | None = None, sidewalks=None):
    """With facades nearby, sidewalk. Where it drops, guardrail. Where it rises, brushy bank; a wall only if the map has one or if a house
    sits on top. At junctions, nothing. 0 nothing, 1 wall, 2 guardrail, 3 sidewalk, 5 bank. Then, in `mount`: 4 asphalt continues,
    6 tall retaining wall, 7 sidewalk with parked cars in front."""
    d = np.gradient(p[:, :2], axis=0)
    n = np.stack([d[:, 1], -d[:, 0]], 1) / np.maximum(np.hypot(*d.T), 1e-6)[:, None]  # right of the direction of travel, with y north
    out = []
    # In the middle of a village there is a sidewalk on both sides, also where a square, courtyard or parking lot opens up.
    neighbor_counts = np.zeros(len(p), int)
    if houses is not None:
        neighbor_counts = np.array([len(v) for v in houses.query_ball_point(p[:, :2], 45)])
    village = neighbor_counts > 50
    for sign_of in (1, -1):
        a = np.stack([sample_grid(z, step, p[:, :2] + n * sign_of * m) - p[:, 2] for m in (16, 22)])
        c = np.where(a.max(0) > 2, 1, np.where((a.min(0) < -2.8) & (neighbor_counts < 30), 2, 0))
        climbs = c == 1
        wall = np.zeros(len(p), bool)
        if houses is not None:
            wall |= houses.query(p[:, :2] + n * sign_of * 14)[0] < 11
        if walls is not None:
            wall |= walls.query(p[:, :2] + n * sign_of * 5)[0] < 5
        c[climbs & ~wall] = 5
        q = p[:, :2] + n * sign_of * 6
        if houses is not None:
            c[(houses.query(p[:, :2] + n * sign_of * 9)[0] < 8) & (neighbor_counts >= 25)] = (
                3  # next to a lone house on the road there is no sidewalk
            )
        c[village & (c != 1) & (np.abs(a).max(0) < 2.5)] = 3
        if streets is not None:
            c[(streets.query(q)[0] < 7) & (c != 3)] = 0
        vote_counts = np.stack([ndi.uniform_filter1d((c == v).astype(float), 13, mode="nearest") for v in (3, 1, 2, 5, 0)])
        c = np.array([3, 1, 2, 5, 0])[vote_counts.argmax(0)]
        for v in (1, 2, 3, 5):  # no isolated pieces under 16 m
            for i, j in runs_of(c == v):
                if j - i < (14 if v == 3 and not village[i:j].any() else 8):
                    c[i:j] = 0
        for i, j in runs_of((c == 0) & village):  # a short gap between two sidewalks is also sidewalk
            if j - i < 15 and i and j < len(c) and c[i - 1] == 3 and c[j] == 3:
                c[i:j] = 3
        map_view = value_along(sidewalks, p, n * sign_of)  # if the map says so, the map wins
        c[(map_view == 0) & (c == 3)] = 0
        c[map_view == 1] = 3
        out.append("".join(map(str, c)))
    return out


# ---------- references and timings ----------


def references(centerline, osm_elements, to_meters):
    """Landmarks and villages in riding order, once per pass. A neighborhood or hamlet only if crossed and there is no village nearby."""
    s, villages, milestones = np.arange(len(centerline)) * _s(centerline[:, :2])[-1] / (len(centerline) - 1), [], []
    for e in osm_elements:
        t = e.get("tags", {})
        if e["type"] != "node":
            continue
        q = lambda: np.hypot(*(centerline[:, :2] - to_meters([e])[0]).T)
        if t.get("place") and t.get("name"):
            d, large = q(), t["place"] in ("town", "village")
            for a, b in runs_of(d < (500 if large else 90)):
                i = a + int(d[a:b].argmin())
                # You enter a village before reaching its center.
                m = max(s[a], s[i] - 350) if large else max(s[a], s[i] - 80)
                villages.append((0 if large else 1, float(d[i]), round(float(m), 1), t.get("name:es") or t["name"]))
        elif t.get("highway") == "milestone" and (t.get("distance") or t.get("pk")):
            d = q()
            for a, b in runs_of(d < 15):
                milestones.append(
                    {"m": round(float(s[a + int(d[a:b].argmin())]), 1), "kind": "milestone", "name": t.get("distance") or t["pk"]}
                )
    out = []
    for degree_rank, _, m, name in sorted(villages):
        if all(abs(m - r["m"]) > 900 and (r["name"] != name or abs(m - r["m"]) > 1500) for r in out):
            out.append({"m": m, "kind": "village", "name": name})
    return sorted(out + milestones, key=lambda r: r["m"])


def timings(ride, road_trace):
    """Seconds and watts every 10 m of the journey, without stops."""
    if ride.watts is None or not ride.has_times:
        return None
    pos = road_trace.to_route(ride.d)
    x = np.arange(0, road_trace.extent + 10, 10.0)
    x[-1] = road_trace.extent
    u, i = np.unique(pos, return_index=True)
    t = np.interp(x, u, ride.t[i])
    t[-1] = ride.t[-1]
    dt = np.r_[0, np.diff(ride.t)]
    e = np.cumsum(ride.watts * dt)
    ex = np.interp(t, ride.t + np.arange(len(ride.t)) * 1e-9, e)
    w = np.r_[0, np.diff(ex) / np.maximum(np.diff(t), 1e-6)]
    w[np.r_[True, np.diff(t) < 1e-3]] = np.nan
    ok = np.isfinite(w)
    w = np.interp(x, x[ok], w[ok])
    return np.stack([t, np.clip(w, 0, 2000)], 1).astype("<f4")


def segments_on_route(segments, road_trace):
    cuts = road_trace.to_route(np.array([t.start for t in segments] + [segments[-1].until]))
    cuts[0], cuts[-1] = 0, road_trace.extent
    return [
        {"start": round(float(a), 1), "until": round(float(b), 1), "watts": t.watts}
        for t, a, b in zip(segments, cuts, cuts[1:])
        if b - a > 1
    ]


# ---------- exceptions ----------


def apply_exceptions(parts: dict[str, dict], exceptions: dict[str, dict]):
    """What is fixed by hand. Applied at the end and touches no other piece."""
    for k, c in exceptions.items():
        if k not in parts:
            raise RouteError(f"Cannot find {k} in this route")
        if c.get("remove"):
            del parts[k]
            continue
        for field in ("n", "usage", "year", "roof", "color", "wall", "lowPart", "traits"):
            if field in c:
                parts[k][field] = c[field]
        if ("lowPart" in c or "traits" in c) and "wall" not in parts[k]:
            parts[k]["wall"] = "r"  # without material they would not be readable
        if "move" in c:
            dx, dy = c["move"]
            parts[k]["footprint"] = parts[k]["footprint"] + [dx, dy]
    return parts


# ---------- assembly ----------


def _to_webp(a, quality=80):
    from PIL import Image

    b = io.BytesIO()
    Image.fromarray(a).save(b, "WEBP", quality=quality, method=4)
    return b.getvalue()


def road_surface(t, elevations, centerline3d):
    """All the asphalt at ground level, ridden and otherwise. Bridges are separate: they pass above."""
    polylines = [(centerline3d[i:j, :2], centerline3d[i:j, 2], 3.0) for i, j in runs_of(t.axis_type < 0) if j - i > 1]
    ridden, own_routes, times_count, open_slot, supports = len(polylines), {a.id for a in t.edges}, {}, {}, []
    for a in [*t.edges, *(a for a in t.others if a.id in elevations)]:
        if _s(a.points)[-1] < 0.5:
            continue
        p = resample_line(np.c_[a.points, elevations[a.id]], 2)
        if a.bridge or a.tunnel:
            supports += [
                (q[:, :2], q[:, 2], a.width, a.id in own_routes) for q in ((p[1:4], p[-4:-1]) if len(p) > 8 else (p[1:-1],)) if len(q)
            ]
            continue
        polylines.append((p[:, :2], p[:, 2], a.width))
        ridden += a.id in own_routes
        for e, q in zip(a.endpoints, (p[0, :2], p[-1, :2])):
            times_count[e] = times_count.get(e, 0) + 1
            open_slot[e] = q
    return Surface(polylines, [open_slot[e] for e, n in times_count.items() if n > 2], t.roundabouts, ridden, supports)


def sea(osm_elements, to_meters, bounds):
    """The sea inside the box (x0, y0, x1, y1). In OpenStreetMap the coast is drawn with land on the left and water on the right."""
    import shapely
    from shapely.geometry import LineString, Polygon, box

    coast = [
        to_meters(e["geometry"])
        for e in osm_elements
        if e["type"] == "way" and e.get("tags", {}).get("natural") == "coastline" and len(e.get("geometry", [])) > 1
    ]
    if not coast:
        return Polygon()
    frame = box(*bounds)
    inside = [q for q in (LineString(p).intersection(frame) for p in coast) if not q.is_empty]
    faces = [g for g in shapely.polygonize([q for q in getattr(shapely.union_all([frame.boundary, *inside]), "geoms", [])]).geoms]
    a, b = np.concatenate([p[:-1] for p in coast]), np.concatenate([p[1:] for p in coast])
    v = b - a
    extent = np.hypot(*v.T)
    a, v, extent = a[extent > 0.2], v[extent > 0.2], extent[extent > 0.2]
    n = np.c_[v[:, 1], -v[:, 0]] / extent[:, None]  # to the right of the direction the line runs
    middle, vote_counts = a + v / 2, []
    for g in faces:
        shapely.prepare(g)
        wet_length, dry = (float(extent[shapely.contains_xy(g, *(middle + s * n * 0.1).T)].sum()) for s in (1, -1))
        vote_counts.append(wet_length > dry)
    return shapely.union_all([g for g, s in zip(faces, vote_counts) if s])


def attached(p, roadway, clearance=8.0, consecutive=30.0):
    """Points of a river running beside the street: its water ribbon, wider than the riverbed, would flood it. One that only crosses it would not."""
    import shapely

    out = shapely.dwithin(roadway, shapely.points(p[:, :2]), clearance)
    for i, j in runs_of(out):
        if np.hypot(*np.diff(p[i:j, :2], axis=0).T).sum() < consecutive:
            out[i:j] = False
    return out


def ponds(relation, to_meters):
    """The water of a relation: its shore arrives in several separate lines, with the islets apart."""
    import shapely
    from shapely.geometry import LineString

    sides = {
        r: [
            LineString(to_meters(m["geometry"]))
            for m in relation.get("members", [])
            if m.get("role") == r and len(m.get("geometry") or []) > 1
        ]
        for r in ("outer", "inner")
    }
    full, islands = (
        shapely.union_all(shapely.polygonize([q for q in getattr(shapely.union_all(v), "geoms", [shapely.union_all(v)])]).geoms)
        if v
        else None
        for v in sides.values()
    )
    if full is None:
        return []
    g = full if islands is None else full.difference(islands)
    return [q for q in getattr(g, "geoms", [g]) if q.geom_type == "Polygon" and not q.is_empty]


def water_sheet(osm_elements, to_meters, z, bounds=None):
    """Rivers with a surface on the map. The elevation is that of the terrain at its centerline, never rising downstream; where the tide reaches, that of the sea."""
    from shapely.geometry import Polygon, box

    water, axles, salty = [], [], []
    for e in osm_elements:
        t = e.get("tags", {})
        if e["type"] == "relation" and t.get("natural") == "water":
            (salty if bounds is not None and t.get("tidal") == "yes" else water).extend(ponds(e, to_meters))
        if e["type"] != "way" or len(e.get("geometry", [])) < 2:
            continue
        if (t.get("natural") == "water" or t.get("waterway") == "riverbank") and len(e["geometry"]) > 3:
            water.append(Polygon(to_meters(e["geometry"])))
        elif t.get("waterway") == "river" and t.get("tunnel", "no") == "no":
            p = resample_line(to_meters(e["geometry"]), 8)
            axles.append(
                (p, np.minimum.accumulate(ndi.gaussian_filter1d(ndi.minimum_filter1d(sample_grid(z, Z_STEP, p), 5), 4, mode="nearest")))
            )
    if axles:  # a pond up in the woodland is not at river level
        kdtree = cKDTree(np.concatenate([p for p, _ in axles]))
        water = [g for g in water if kdtree.query(np.asarray(g.exterior.coords))[0].min() < 40]
    water = water if axles else []
    if bounds is not None:
        import shapely

        m = shapely.union_all([sea(osm_elements, to_meters, bounds), *(g.intersection(box(*bounds)) for g in salty)])
        if not m.is_empty:
            # The sea has no centerline: it is seeded with points at zero elevation so no nearby river raises it. A river crossing an estuary keeps its own height.
            shapely.prepare(m)
            x, y = np.meshgrid(np.arange(bounds[0], bounds[2], 40.0), np.arange(bounds[1], bounds[3], 40.0))
            q = np.c_[x.ravel(), y.ravel()]
            shore = shapely.get_coordinates(shapely.segmentize(m.boundary, 15))
            q = np.concatenate([q[shapely.contains_xy(m, q[:, 0], q[:, 1])], shore])
            axles = [(p[f], y[f]) for p, y in axles for f in [~shapely.contains_xy(m, p[:, 0], p[:, 1])] if f.any()]
            water, axles = [*water, m], [*axles, (q, np.zeros(len(q)))]
    return WaterSheet(water, axles)


def retaining_walls(p, sign_of, middle, high_points: cKDTree | None, high_y, z0=None):
    """Meters of wall at each point of one side. Only where the railway track runs close alongside and above AND the original terrain already rises almost 3 m at the
    roadway edge over 40 m. It prefers silence to invention: calibrated against sites checked by eye (bank on one route, m 6,400 and 8,500), it
    misses the odd short real wall (m 6,600 and 10,200)."""
    if high_points is None:
        return np.zeros(len(p))
    d = np.gradient(p[:, :2], axis=0)
    d /= np.maximum(np.hypot(*d.T), 1e-6)[:, None]
    n = np.stack([d[:, 1], -d[:, 0]], 1) * sign_of
    h = np.zeros(len(p))
    for i, v in enumerate(high_points.query_ball_point(p[:, :2] + n * (middle + 11), 11)):
        for j in v:
            lat, climbs = float((high_points.data[j] - p[i, :2]) @ n[i]), float(high_y[j] - p[i, 2])
            if middle + 3 < lat < middle + 20 and climbs > max(3.2, 0.28 * (lat - middle)):
                h[i] = max(h[i], min(7.0, climbs * 0.72))
    if z0 is not None:
        edge = sample_grid(z0, Z_STEP, p[:, :2] + n * middle) - p[:, 2]
        h[ndi.uniform_filter1d(edge, 9, mode="nearest") < 2.2] = 0
    h = ndi.maximum_filter1d(h, 5)
    for i, j in runs_of(h > 0):
        if j - i < 20:  # under 40 m it would be a lone wall in the middle of nowhere
            h[i:j] = 0
    finale = ndi.distance_transform_edt(np.r_[False, h > 0, False])[1:-1]  # starts and ends gradually
    return np.where(h > 0, ndi.uniform_filter1d(h, 7, mode="nearest") * np.clip(finale / 7, 0.12, 1), 0)


def stair(p, sign_of, middle, others):
    """(height, distance to centerline) of the wall holding up another ridden street, close and higher. The 5 m terrain model cannot resolve a step between the
    two and the upper one was left in the air. `others`: [(points n x 3, width)]."""
    d = np.gradient(p[:, :2], axis=0)
    d /= np.maximum(np.hypot(*d.T), 1e-6)[:, None]
    n = np.stack([d[:, 1], -d[:, 0]], 1) * sign_of
    h, far = np.zeros(len(p)), np.zeros(len(p))
    for q, width in others:
        if len(q) < 2:
            continue
        q = resample_line(q[:, :3], 1)
        e, j = cKDTree(q[:, :2]).query(p[:, :2])
        lat, climbs = ((q[j, :2] - p[:, :2]) * n).sum(1), q[j, 2] - p[:, 2]
        gap = lat - width / 2 - middle
        yes = (np.abs(e - lat) < 0.8) & (gap > 0.8) & (gap < 4.5) & (climbs > 1.0) & (climbs < 5) & (climbs > h)
        h[yes], far[yes] = climbs[yes], (lat - width / 2 - 0.65)[yes]
    for i, j in runs_of(h > 0):
        if j - i < 4:
            h[i:j] = 0
    return h, far


def outside_crossing(q, own_door, own_routes, clearance=0.7):
    """The pieces of a wall or railing measured beside a street that do not fall on another one that is also ridden: an adjoining bike lane, for example."""
    badly = np.zeros(len(q), bool)
    for k, p, width, _, tunnel, _ in own_routes:
        if (
            k == own_door
            or tunnel
            or len(p) < 2
            or (p[:, :2].max(0) < q[:, :2].min(0) - 9).any()
            or (p[:, :2].min(0) > q[:, :2].max(0) + 9).any()
        ):
            continue
        e = resample_line(p[:, :3], 1)
        d, i = cKDTree(e[:, :2]).query(q[:, :2])
        badly |= (d < width / 2 + clearance) & (np.abs(e[i, 2] - q[:, 2]) < 3)
    return [q[i:j] for i, j in runs_of(~badly) if j - i > 3] if badly.any() else [q]


def no_overtaking(road_trace, centerline3d, lane_lines):
    """[[from, to]] in route meters where the center line is solid. A junction between two solid stretches, unpainted, also counts."""
    v = np.zeros(len(centerline3d), int)
    for k in set(road_trace.axis_type.tolist()):
        r = lane_lines.get(f"edge-{road_trace.edges[k].id}") if k >= 0 else None
        if r:
            i = np.flatnonzero(road_trace.axis_type == k)
            v[i] = r[1][r[0].query(centerline3d[i, :2])[1]]
    for i, j in runs_of(v == 0):
        if j - i < 30 and (i == 0 or v[i - 1] == 2) and (j == len(v) or v[j] == 2):
            v[i:j] = 2
    step = road_trace.extent / (len(centerline3d) - 1)
    return [[round(i * step, 1), round((j - 1) * step, 1)] for i, j in runs_of(v == 2) if j - i > 2]


def yield_lines(edges, roundabouts, sup):
    """Yield marking at each roundabout entry: a row of short stripes across the entering lane. Four-point quads."""
    en = {e: a.roundabout for a in edges if a.roundabout >= 0 for e in a.endpoints}
    ring = {}
    for a in edges:
        if a.roundabout >= 0:
            ring[a.roundabout] = max(ring.get(a.roundabout, 0), a.width)
    out = []
    for a in edges:
        if a.roundabout >= 0 or a.bridge or a.tunnel or _s(a.points)[-1] < 8:
            continue
        for finale in (0, 1):
            g = en.get(a.endpoints[finale], -1)
            if g < 0 or (a.is_single and finale == 0):  # a one-way road only gives way where it arrives
                continue
            c, r = roundabouts[g]
            p = resample_line(a.points if finale else a.points[::-1], 0.5)  # direction of travel toward the roundabout
            outside = np.flatnonzero(np.hypot(*(p - c).T) > r + ring[g] / 2 + 0.6)
            if not len(outside) or not 1 <= outside[-1] < len(p) - 1:
                continue
            i = outside[-1]
            d = p[i + 1] - p[i - 1]
            d /= max(np.hypot(*d), 1e-6)
            n = np.array([d[1], -d[0]])  # right
            lo, hi = (-a.width / 2 + 0.3, a.width / 2 - 0.3) if a.is_single else (0.15, a.width / 2 - 0.3)
            for x in np.arange(lo, hi - 0.35, 0.8):
                q = np.array([p[i] + n * u + d * v for u, v in ((x, 0), (x + 0.45, 0), (x + 0.45, 0.4), (x, 0.4))])
                if sup.inside(q).all():
                    out.append(q)
    return out


def paintwork(p, width, smooth_one, sup):
    """Where there are painted lines and which sides lead onto more asphalt. Lines: not in roundabouts, on one-way streets or at junctions."""
    d = np.gradient(p[:, :2], axis=0)
    n = np.stack([d[:, 1], -d[:, 0]], 1) / np.maximum(np.hypot(*d.T), 1e-6)[:, None]
    opens = [
        ndi.binary_dilation(np.any([sup.inside(p[:, :2] + n * g * (width / 2 + m)) for m in (0.7, 1.5, 2.4)], 0), iterations=2)
        for g in (1, -1)
    ]
    swatch = np.zeros(len(p), bool) if smooth_one else ~(opens[0] | opens[1])
    for i, j in runs_of(swatch):
        if j - i < 10:  # less than 20 m between two side streets: the lines would appear and vanish at every step
            swatch[i:j] = False
    return swatch, opens[0], opens[1]


def mount(
    id,
    name,
    ride,
    road_trace,
    elevations,
    centerline3d,
    gradient,
    axis_width,
    segments,
    osm_elements,
    to_meters,
    frame,
    layers,
    exceptions=None,
    houses=None,
    sup=None,
    details=(),
    water=None,
    rail_lines=None,
):
    """marco: Box of the whole area. capas: dict with z (5 m, the whole frame), cob, foto (2 m), sombra (5 m), all for `near`, foto_lejos and cerca. casas: those of edificios.juntar."""
    A, H = frame.width, frame.high
    z, near = layers["z"], layers["near"]
    offset_x, oy = near.x0 - frame.x0, near.y0 - frame.y0
    nc, nf = int(np.ceil(A / SIDE)), int(np.ceil(H / SIDE))
    objects: dict[tuple, dict] = {}

    def put_in(cell, category, x):
        objects.setdefault(cell, {}).setdefault(category, []).append(x)

    def app(p):  # x east, y up, z south, origin at the northwest corner
        return [[round(float(x), 2), round(float(h), 2), round(float(H - y), 2)] for x, y, h in p[:, :3]]

    houses = buildings.merge_houses([], osm_elements, to_meters) if houses is None else houses
    rail_lines = railway.trace_tracks(osm_elements, to_meters, z, Z_STEP) if rail_lines is None else rail_lines
    tracks_list = {k: {"line": v["p"], "tunnel": v["tunnel"], "bridge": v["bridge"]} for k, v in rail_lines.items()}
    everything = apply_exceptions({**{c["id"]: dict(c) for c in houses}, **tracks_list}, exceptions or {})
    # Ridden roadway: one per edge, plus the unmapped chunks.
    sup = sup or road_surface(road_trace, elevations, centerline3d)
    own_routes, unpainted = [], {f"edge-{a.id}" for a in road_trace.edges if a.is_single}
    for a in road_trace.edges:
        own_routes.append((f"edge-{a.id}", np.c_[a.points, elevations[a.id]], a.width, a.bridge, a.tunnel, a.kind))
    for i, j in runs_of(road_trace.axis_type < 0):
        i, j = max(0, i - 1), min(len(centerline3d), j + 1)
        if j - i > 1:
            own_routes.append((f"trace-{i}", centerline3d[i:j], 3.0, False, False, "path"))
    facades = [resample_line(np.r_[e["footprint"], e["footprint"][:1]], 4) for e in everything.values() if "footprint" in e]
    wall_points = cKDTree(np.concatenate(facades)) if facades else None
    others = [a for a in road_trace.others if a.kind.removesuffix("_link") in CAR_HIGHWAYS and _s(a.points)[-1] > 6]
    in_other_roads = cKDTree(np.concatenate([resample_line(a.points, 4) for a in others])) if others else None
    ridden = np.concatenate([p[:, :2] for _, p, *_ in own_routes])
    own_ones = cKDTree(ridden)
    asphalt = cKDTree(
        np.concatenate([resample_line(p[:, :2], 4) for _, p, *_ in own_routes] + [resample_line(a.points, 4) for a in others])
    )
    # A footbridge or a map that does not match: there are no houses where you ride.
    on_top = buildings.Neighbors([e["footprint"] for e in everything.values() if "footprint" in e]).en(
        np.concatenate([resample_line(p[:, :2], 1) for _, p, *_ in own_routes])
    )
    on_top = set(on_top.tolist())
    intact = [e for i, e in enumerate(e for e in everything.values() if "footprint" in e) if i not in on_top]
    # Where the map and Catastro disagree, a facade ended up inside the roadway: the excess is trimmed.
    lane = shapely.union_all(
        [shapely.LineString(p[:, :2]).buffer(w / 2 + 0.9, quad_segs=3) for _, p, w, _, tunnel, _ in own_routes if not tunnel and len(p) > 1]
    )
    shapely.prepare(lane)
    free_ones = []
    for e in intact:
        g = shapely.Polygon(e["footprint"])
        if g.is_valid and lane.intersects(g):
            q = max(getattr(q := g.difference(lane), "geoms", [q]), key=lambda x: x.area, default=None)
            p = (
                None
                if q is None or q.is_empty or q.geom_type != "Polygon"
                else buildings.clean_up(np.asarray(q.simplify(0.15).exterior.coords)[:-1])
            )
            if p is None or len(p) < 3 or buildings.area(p) < max(8, 0.35 * g.area):
                continue
            e = {**e, "footprint": p}
        free_ones.append(e)
    intact = free_ones
    out = buildings.describe(intact, asphalt, z, Z_STEP)
    # Streets with detail: which business is on each ground floor.
    request = layers.get("streets") or {}
    axis_step = road_trace.extent / (len(centerline3d) - 1)
    ranges = (
        street.villages(centerline3d[:, :2], [e["footprint"] for e in intact], axis_step)
        if request.get("ranges") is None and "streets" in layers
        else request.get("ranges")
    )
    segment = street.segment_of(ranges, centerline3d[:, :2], axis_step)
    detailed, in_segment = street.buildings(out, segment), cKDTree(segment) if len(segment) else None
    street.rest_on_street(
        out, detailed, segment, lambda q: sample_grid(z, Z_STEP, q), street.segment_of(ranges, centerline3d[:, 2], axis_step)
    )
    signs = street_furniture.signs(
        [*details, *(street.add_up(details, request.get("businesses", []), to_meters, segment) if in_segment else [])],
        to_meters,
        road_trace.centerline,
        out,
    )
    if (
        in_segment
    ):  # a house with a business gets a shop window even if set somewhat back from the route: otherwise the sign sat on a blank wall
        detailed |= {o["house"] for o in signs if in_segment.query(o["p"])[0] < 46}
    street.doorways(out, detailed, request.get("doorways") or [])
    for i, e in enumerate(out):
        if i in detailed:
            e["detailed"] = 1
            e["shopUnits"] = [
                {"p": [round(float(o["p"][0]), 2), round(float(H - o["p"][1]), 2)], "w": o["w"], "g": o["g"]}
                for o in signs
                if o["house"] == i
            ]
            has_business = any(o["g"] != "doorway" for o in e["shopUnits"])
            e["shopUnits"] = street.number_(
                e["shopUnits"],
                [{"p": [round(float(o["p"][0]), 2), round(float(H - o["p"][1]), 2)], "n": o["n"]} for o in e.get("doorways", [])],
            )
            if has_business and "t" not in (e.get("traits") or ""):
                e["traits"] = (
                    e.get("traits") or ""
                ) + "t"  # there is a business: the ground floor is a shop even if the photo did not say so
    for e in out:
        c = e["footprint"].mean(0)
        put_in(
            (int(c[0] // SIDE), int(c[1] // SIDE)),
            "buildings",
            {
                "id": e["id"],
                "house": e["house"],
                "footprint": [[round(float(x), 2), round(float(H - y), 2)] for x, y in e["footprint"]],
                "sides": e["sides"],
                "n": e["n"],
                "usage": e["usage"],
                "year": e["year"],
                "elevation": round(e["elevation"], 2),
                **{k: e[k] for k in ("roof", "color", "q", "wall", "lowPart", "traits", "detailed", "shopUnits") if e.get(k)},
            },
        )

    def continuous_line(p, right, left):
        """Solid center line: on a street with a sidewalk on both sides, and on a sharp bend and about 30 m before it. Otherwise, dashed."""
        t = np.unwrap(np.arctan2(*np.gradient(p[:, :2], axis=0).T))
        curve = np.abs(ndi.uniform_filter1d(np.gradient(t) / STEP, 21, mode="nearest")) > 1 / 90
        village = np.array([a in "37" and b in "37" for a, b in zip(right, left)])
        c = ndi.binary_dilation(curve, iterations=14) | village
        for i, j in runs_of(~c):
            if j - i < 20:  # a short straight leaves no room to overtake
                c[i:j] = True
        return c

    steps = [to_meters([e])[0] for e in details if e["type"] == "node" and e.get("tags", {}).get("highway") == "crossing"]
    pedestrian_crossings = cKDTree(np.array(steps)) if steps else None
    says_sidewalk, says_parking = (said(osm_elements, to_meters, v) for v in ("sidewalk", "parking"))
    parapets, sidewalks, lane_lines = street_furniture.walls([*osm_elements, *details], to_meters), [], {}
    high_points = [resample_line(e["line"], 4) for e in everything.values() if "line" in e and not (e["tunnel"] or e["bridge"])]
    high_points = np.concatenate(high_points) if high_points else None
    high_tree = cKDTree(high_points[:, :2]) if high_points is not None else None
    laser, plants = layers.get("laser"), shapely.STRtree([shapely.Polygon(e["footprint"]) for e in intact])
    for k, p, width, bridge, tunnel, kind in own_routes:
        # Measured walls and railings. Where there is a measurement, the rules stay silent.
        real = (
            edges.chunks(resample_line(p, 1), width, laser, sup, plants, lambda q: sample_grid(z, Z_STEP, q))
            if laser is not None and width >= 3.8 and not (bridge or tunnel)
            else None
        )
        for _, what, q in real[0] if real else ():
            for cell, t in (v for s in outside_crossing(q, k, own_routes) for v in cut_at(s)):
                put_in(cell, "edges", {"t": what, "p": app(t), "h": [round(float(v), 2) for v in t[:, 3]]})
        p = resample_line(p, STEP)
        right, left = (
            sides(p, z, Z_STEP, wall_points, in_other_roads, parapets, says_sidewalk)
            if width >= 3.8 and not (bridge or tunnel)
            else ("0" * len(p),) * 2
        )
        if kind in PATH_TYPES:  # a dirt track has no guardrail: if there is something, the laser will say
            right, left = right.replace("2", "0"), left.replace("2", "0")
        if bridge:
            other_ones = [resample_line(q, 2) for o, q, _, b, _, _ in own_routes if b and o != k and len(q) > 1]
            right, left = parapets_of(p, width / 2 + 1.0, sup, np.concatenate(other_ones) if other_ones else None)
        swatch = np.full(len(p), k not in unpainted)
        if not (bridge or tunnel):
            swatch, a, b = paintwork(p, width, k in unpainted, sup)
            if pedestrian_crossings is not None:
                swatch &= pedestrian_crossings.query(p[:, :2])[0] > 2.8
            # 4: the asphalt continues on that side. No verge, wall or sidewalk.
            right, left = ("".join("4" if h else c for c, h in zip(l, g)) for l, g in ((right, a), (left, b)))
        t = np.gradient(p[:, :2], axis=0)
        t /= np.maximum(np.hypot(*t.T), 1e-6)[:, None]
        side = []
        for l, g in ((right, 1), (left, -1)):
            c, n = np.array(list(l)), np.stack([t[:, 1], -t[:, 0]], 1) * g
            push_away = np.full(len(p), np.inf)
            if real:
                v = real[1][g]
                i = np.round(np.linspace(0, len(v) - 1, len(p))).astype(int)
                push_away = ndi.minimum_filter1d(v[i], 3)
                c[c == "1"] = "5"
                c[c == "2"] = "0"
                c[(c == "5") & (push_away < 7)] = "0"  # brush does not grow between the verge and the wall
                c[(c == "3") & (push_away < 1.2)] = "0"  # the sidewalk does not fit
            elif not (bridge or tunnel):
                h = retaining_walls(p, g, width / 2, high_tree, high_points[:, 2] if high_points is not None else None, layers.get("z0"))
                h[np.isin(c, ("3", "4"))] = 0
                for i, j in runs_of(h > 0):
                    if j - i > 6:
                        c[i:j] = "6"
                        h[i:j] = h[i:j] * np.clip((np.minimum(np.arange(j - i), np.arange(j - i)[::-1]) + 1) / 7, 0.12, 1)
                        m = np.c_[p[i:j, :2] + n[i:j] * (width / 2 + 1.6), p[i:j, 2], h[i:j]][::g]  # always with the road on the left
                        for cell, q in cut_at(m):
                            put_in(cell, "walls", {"p": app(q), "h": [round(float(v), 1) for v in q[:, 3]]})
            if not (bridge or tunnel):
                h, d = stair(
                    p,
                    g,
                    width / 2,
                    [
                        (q, w)
                        for o, q, w, b, u, _ in own_routes
                        if o != k
                        and not (b or u)
                        and np.hypot(*(np.clip(p[len(p) // 2, :2], q[:, :2].min(0), q[:, :2].max(0)) - p[len(p) // 2, :2]))
                        < 2 * len(p) + 20
                    ],
                )
                for i, j in runs_of(
                    (h > 0) & (c != "4") & (c != "6") & (push_away > 6)
                ):  # if the laser already measured something there, it wins
                    c[i:j] = "6"
                    m = np.c_[p[i:j, :2] + n[i:j] * d[i:j, None], p[i:j, 2], h[i:j]][::g]
                    for cell, q in cut_at(m):
                        put_in(cell, "walls", {"p": app(q), "h": [round(float(v), 1) for v in q[:, 3]]})
            if wall_points is not None and width >= 4:  # room to park: wide sidewalk in a village
                open_slot = (c == "3") & (np.array([len(v) for v in wall_points.query_ball_point(p[:, :2], 45)]) > 55)
                open_slot &= wall_points.query(p[:, :2] + n * (width / 2 + 2.6))[0] > 1.7
                map_view = value_along(says_parking, p, n)
                open_slot = (open_slot | ((map_view == 1) & (c == "3"))) & (map_view != 0)
                open_slot &= push_away > 2.4
                open_slot &= ~np.any([sup.inside(p[:, :2] + n * (width / 2 + m)) for m in (0.8, 2.2, 3.8)], 0)
                for i, j in runs_of(open_slot):
                    if j - i > 9:
                        c[i + 1 : j - 1] = "7"
            if not (bridge or tunnel):  # on paved ground there is no grass verge: the pavement continues
                q = p[:, :2] + n * (width / 2 + 1.5) - (offset_x, oy)
                row, col = (np.clip((q[:, i] / COVER_STEP).astype(int), 0, layers["cover_grid"].shape[1 - i] - 1) for i in (1, 0))
                hard = ndi.median_filter((layers["cover_grid"][row, col] == BUILT_UP).astype("uint8"), 5, mode="nearest") > 0
                c[(c == "0") & hard] = "4"
            for i, j in runs_of(np.isin(c, ("3", "7"))):
                if j - i > 5:
                    sidewalks.append((p[i:j, :2], p[i:j, 2], n[i:j], width / 2, c[i:j] == "7"))
            side.append("".join(c))
        right, left = side
        s = _s(p[:, :2])
        swatch = np.where(swatch, 1 + continuous_line(p, right, left), 0)  # 0 none, 1 dashed, 2 solid
        lane_lines[k] = (cKDTree(p[:, :2]), swatch)
        fine = in_segment.query(p[:, :2])[0] < 6 if in_segment and not (bridge or tunnel) else np.zeros(len(p), bool)
        q = np.c_[p, s, [int(c) for c in right], [int(c) for c in left], swatch, fine]
        for cell, t in cut_at(q, codes=4):
            put_in(
                cell,
                "roadways",
                {
                    "id": k,
                    "kind": kind,
                    "width": width,
                    "bridge": bridge,
                    "tunnel": tunnel,
                    "s": round(float(t[0, 3]), 2),
                    "points": app(t),
                    "right": "".join(str(int(v)) for v in t[:, 4]),
                    "left": "".join(str(int(v)) for v in t[:, 5]),
                    "swatch": "".join(str(int(v)) for v in t[:, 6]),
                    **({"detailed": "".join(str(int(v)) for v in t[:, 7])} if t[:, 7].any() else {}),
                },
            )

    def laid_down(p, step=6.0, gentle=3):
        q = resample_line(p, step)
        return np.c_[q, ndi.gaussian_filter1d(sample_grid(z, Z_STEP, q), gentle, mode="nearest")]

    inside = lambda p: (p[:, 0] > 0) & (p[:, 1] > 0) & (p[:, 0] < A) & (p[:, 1] < H)
    bridge_decks = [resample_line(q, 2) for _, q, _, b, _, _ in own_routes if b and len(q) > 1]
    bridge_decks = np.concatenate(bridge_decks) if bridge_decks else None
    for a in others:
        if a.tunnel:
            continue
        in_network = a.id in elevations
        p = resample_line(np.c_[a.points, elevations[a.id]], 2 if a.bridge else 4) if in_network else laid_down(a.points, 4, 2)
        ensure_clear = ((own_ones.query(p[:, :2])[0] > 1.5) | in_network) & inside(p)
        if a.bridge:
            p = np.c_[p, [[int(c) for c in v] for v in zip(*parapets_of(p, a.width / 2 + 0.5, sup, bridge_decks, 2.6))]]
        for i, j in runs_of(ensure_clear):
            if j - i > 1:
                for cell, t in cut_at(p[i:j], codes=2 if a.bridge else 0):
                    side = (
                        {"bridge": True, "right": "".join(str(int(v)) for v in t[:, 3]), "left": "".join(str(int(v)) for v in t[:, 4])}
                        if a.bridge
                        else {}
                    )
                    put_in(
                        cell,
                        "streets",
                        {
                            "id": a.track,
                            "kind": a.kind,
                            "width": a.width,
                            "points": app(t),
                            **side,
                            **({"joined": True} if in_network and not a.bridge else {}),
                        },
                    )
    for q in yield_lines([*road_trace.edges, *(a for a in others if a.id in elevations)], road_trace.roundabouts, sup):
        c = q.mean(0)
        put_in((int(c[0] // SIDE), int(c[1] // SIDE)), "marks", app(np.c_[q, sup.elevation(q)]))
    things, crosswalks = street_furniture.gather(
        road_trace,
        [*details, *(e for e in osm_elements if "power" in e.get("tags", {}))],
        to_meters,
        elevations,
        z,
        Z_STEP,
        sup,
        [e["footprint"] for e in intact],
        sidewalks,
    )
    for e in out:
        if e.get("tower") and not any(o["t"] == "belfry" and np.hypot(*(o["p"] - e["tower"][:2])) < 25 for o in things):
            x, y, w, h = e["tower"]
            things.append({"t": "belfry", "p": np.array([x, y]), "y": e["elevation"], "r": e["spin"], "h": round(h, 1), "k": round(w, 1)})
    if layers.get("canopy") is not None:  # to the laser, a mine headframe or a power pylon is also something tall that is not a house
        canopy = np.where(layers["canopy"] > 38 * 4, 0, layers["canopy"])
        for o in things:
            r = {"pylon": 14, "tower": 8, "smokestack": 7, "belfry": 6, "post": 4, "streetLamp": 3}.get(o["t"])
            if r:
                x, y = (o["p"][0] - offset_x) / CANOPY_STEP, (o["p"][1] - oy) / CANOPY_STEP
                k = r / CANOPY_STEP
                canopy[max(0, int(y - k)) : max(0, int(y + k) + 1), max(0, int(x - k)) : max(0, int(x + k) + 1)] = 0
        layers = {**layers, "canopy": canopy.astype("uint8")}
    for q in crosswalks:
        c = q.mean(0)
        put_in((int(c[0] // SIDE), int(c[1] // SIDE)), "marks", app(np.c_[q, sup.elevation(q)]))
    point = lambda q, y: [round(float(q[0]), 2), round(float(y), 2), round(float(H - q[1]), 2)]
    for o in things:
        q = o["p"]
        if 0 < q[0] < A and 0 < q[1] < H:
            put_in(
                (int(q[0] // SIDE), int(q[1] // SIDE)),
                "things",
                {
                    "t": o["t"],
                    "p": point(q, o["y"]),
                    "r": o["r"],
                    **({"b": point(o["b"], o["yb"])} if "b" in o else {}),
                    **{k: o[k] for k in ("k", "h") if o.get(k) not in (None, "")},
                },
            )
    axis_tree = cKDTree(road_trace.centerline)
    for o in sorted(signs, key=lambda o: axis_tree.query(o["p"])[0]):  # if not all fit, the nearest
        q, y = o["p"], o["y"]
        put_in((int(q[0] // SIDE), int(q[1] // SIDE)), "signs", {**{k: o[k] for k in ("txt", "k", "r", "w")}, "p": point(q, y)})
    for p in sup.islands:
        c = p.mean(0)
        if inside(p).all():
            put_in((int(c[0] // SIDE), int(c[1] // SIDE)), "islands", {"points": app(np.c_[p, sup.elevation(p)])})
    for k, e in everything.items():
        if "line" in e and not e["tunnel"]:
            p = e["line"]
            for i, j in runs_of(inside(p)):
                if j - i > 1:
                    for cell, t in cut_at(p[i:j]):
                        put_in(cell, "tracksList", {"id": k, "points": app(t), **({"bridge": True} if e["bridge"] else {})})
    for b in railway.mouths({k: v for k, v in rail_lines.items() if k in everything}, z, Z_STEP, asphalt):
        if inside(b["p"][None]).all():
            put_in(
                (int(b["p"][0] // SIDE), int(b["p"][1] // SIDE)),
                "mouths",
                {"p": point(b["p"], b["p"][2]), "d": [round(float(b["d"][0]), 4), round(float(-b["d"][1]), 4)], "width": b["width"]},
            )
    for e in osm_elements:
        t = e.get("tags", {})
        if e["type"] == "way" and "waterway" in t and len(e.get("geometry", [])) > 1 and t.get("tunnel", "no") == "no":
            p = laid_down(to_meters(e["geometry"]))
            p[:, 2] = np.minimum.accumulate(p[:, 2])  # water does not go uphill
            outside = (
                inside(p) if water is None or water.blank else inside(p) & ~water.inside(p[:, :2])
            )  # where there is a water sheet the ribbon is not needed
            outside &= ~sup.inside(p[:, :2])  # under the road it runs in a culvert
            if t["waterway"] == "river":
                outside &= ~attached(p, sup.shape)
            for i, j in runs_of(outside):
                if j - i > 1:
                    for cell, q in cut_at(p[i:j]):
                        put_in(cell, "rivers", {"id": e["id"], "kind": t["waterway"], "points": app(q)})

    # Chunks: where the journey passes within CERCA.
    f, c = np.mgrid[0:nf, 0:nc]
    centre = np.stack([(c.ravel() + 0.5) * SIDE, (f.ravel() + 0.5) * SIDE], 1)
    axis_samples = centerline3d[::10, :2]
    chunk_parts, waters = {}, {}
    for x, y in centre:
        q = np.maximum(np.abs(axis_samples - (x, y)) - SIDE / 2, 0)
        d = np.hypot(*q.T).min()
        if d >= NEAR:
            continue
        i, j = int(x // SIDE), int(y // SIDE)
        x0, y0 = i * SIDE - offset_x, j * SIDE - oy
        if x0 < 0 or y0 < 0 or x0 + SIDE > near.width or y0 + SIDE > near.high:
            continue  # more than 1 km from the journey and outside what was downloaded: the backdrop covers it
        n = SIDE // Z_STEP
        g = Z_MARGIN
        if min(i, j) * n < g or j * n + n + g >= z.shape[0] or i * n + n + g >= z.shape[1]:
            continue
        h = z[j * n - g : j * n + n + g + 1, i * n - g : i * n + n + g + 1][::-1]
        base = float(np.floor(h.min()))
        crop_tile = lambda a, step: a[round(y0 / step) : round((y0 + SIDE) / step), round(x0 / step) : round((x0 + SIDE) / step)][::-1]
        if water is not None and not water.blank and (a := water.chunk(i * SIDE, j * SIDE, SIDE)) is not None:
            v = np.round(np.stack([a[0][:, 0], a[0][:, 2], H - a[0][:, 1]], 1), 2)
            waters[(i, j)] = {"v": v.ravel().tolist(), "i": a[1].ravel().tolist()}
        key_name = f"{i}_{nf - 1 - j}"  # the row grows southward, as in the app
        chunk_objects = {**objects.get((i, j), {}), **({"water": waters[(i, j)]} if (i, j) in waters else {})}
        if (a := sup.chunk(i * SIDE, j * SIDE, SIDE)) is not None:
            v = np.round(np.stack([a[0][:, 0], a[0][:, 2], H - a[0][:, 1]], 1), 2)
            chunk_objects = {**chunk_objects, "asphalt": {"v": v.ravel().tolist(), "i": a[1].ravel().tolist()}}
        woodland_by_chunk = {}
        if layers.get("forest") is not None:
            b, items = species.chunk(crop_tile(layers["forest"][0], species.STEP), layers["forest"][1])
            woodland_by_chunk, chunk_objects = {"forest.u8": b}, {**chunk_objects, "forests": items}
        chunk_parts[key_name] = container.compress_parts(
            {
                "heights.u16": np.clip(np.round((h - base) * 100), 0, 65535).astype("<u2").tobytes(),
                "landCover.u8": crop_tile(layers["cover_grid"], COVER_STEP).tobytes(),
                "shadow.u8": crop_tile(layers["shadow"], SHADOW_STEP).tobytes(),
                **({"canopy.u8": crop_tile(layers["canopy"], CANOPY_STEP).tobytes()} if layers.get("canopy") is not None else {}),
                **woodland_by_chunk,
                "color.webp": _to_webp(np.ascontiguousarray(crop_tile(layers["photo"], 2))),
                "objects.json": json.dumps({"base": base, "near": bool(d < 320), **chunk_objects}, separators=(",", ":")).encode(),
            }
        )
    if H % SIDE:
        raise RouteError("The frame does not match the chunks")

    k = BACKDROP_STEP // Z_STEP
    background = z[::k, ::k][::-1]
    data = {
        "version": VERSION,
        "id": id,
        "name": name,
        "attribution": layers.get("attribution") or ATTRIBUTION,
        **({"approximate": True} if layers.get("approximate") else {}),
        "extent": round(road_trace.extent, 1),
        "climbGain": round(climb(centerline3d[:, 2])),
        "frame": {"width": A, "high": H, "side": SIDE},
        "chunks": sorted(chunk_parts),
        "step": road_trace.extent / (len(centerline3d) - 1),
        "background": {"step": BACKDROP_STEP, "columns": background.shape[1], "rows": background.shape[0]},
        "segments": segments_on_route(segments, road_trace) if segments else None,
        "references": references(centerline3d, osm_elements, to_meters),
        "ride": {"date": ride.date, "ftp": ride.ftp, "maxHeartRate": ride.max_heart_rate, "weight": ride.weight},
    }
    data["solidLines"] = no_overtaking(road_trace, centerline3d, lane_lines)
    p = {
        "route.json": json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
        "centerline.f32": np.c_[centerline3d[:, 0], centerline3d[:, 2], H - centerline3d[:, 1], gradient, axis_width]
        .astype("<f4")
        .tobytes(),
    }
    r = timings(ride, road_trace)
    if r is not None:
        p["real.f32"] = r.tobytes()
    p["background"] = container.compress_parts(
        {
            "heights.u16": np.round(np.clip(background, 0, 6000) * 10).astype("<u2").tobytes(),
            "color.webp": _to_webp(layers["far_photo"][::-1]),
        }
    )
    for key_name, b in chunk_parts.items():
        p[f"t/{key_name}"] = b
    return data, container.write(p)


def set_cover(route, image, width=1440):
    """Puts into the route a view of its own 3D. Can be repeated: it replaces the previous one."""
    from PIL import Image

    im = Image.open(image).convert("RGB")
    im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    b = io.BytesIO()
    im.save(b, "WEBP", quality=82, method=6)
    p = {**container.read(route.read_bytes()), "cover.webp": b.getvalue()}
    _replace(route, p)
    return len(b.getvalue())


def renew_slope(route) -> bool:
    """Recomputes the trainer gradient from the elevation the route already carries. Circuits are left alone: theirs is exact."""
    p = container.read(route.read_bytes())
    meta = json.loads(p["route.json"])
    if meta.get("world") or meta["id"] == "testcircuit":
        return False
    c = np.frombuffer(p["centerline.f32"], "<f4").reshape(-1, 5).copy()
    c[:, 3] = trainer_slope(c[:, 1], meta["step"])
    _replace(route, {**p, "centerline.f32": c.tobytes()})
    return True


def _replace(route, parts):
    portion = route.with_suffix(".part")
    portion.write_bytes(container.write(parts))
    portion.rename(route)
