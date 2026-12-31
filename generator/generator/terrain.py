"""Terrain bedded under the road, what covers the ground and mountain shadow. All grids have south in row 0."""

import math

import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

MEADOW, WOODLAND, SCRUB, WATER, BUILT_UP, ROADWAY, VERGE = range(7)  # BORDE: next to a track, no trees
SUNK_DEPTH, SAFETY_MARGIN, BLEND_DISTANCE = 0.12, 6.0, 17.0
AZIMUTH, SUN_ELEVATION = math.radians(163), math.radians(25)  # the same sun as app/src/valley/light.ts


def settle(z, step, polylines, safety_margin=SAFETY_MARGIN, fade=BLEND_DISTANCE):
    """lineas: [(points n x 2, elevations, width)]. The terrain rises or falls to the road and blends with the natural relief."""
    if not polylines:
        return z
    p = np.concatenate([a for a, _, _ in polylines])
    c = np.concatenate([b for _, b, _ in polylines])
    flat_plane = np.concatenate([np.full(len(a), w / 2 + safety_margin) for a, _, w in polylines])
    near = np.zeros(z.shape, bool)
    f, k = np.round(p[:, 1] / step).astype(int), np.round(p[:, 0] / step).astype(int)
    v = (f >= 0) & (k >= 0) & (f < z.shape[0]) & (k < z.shape[1])
    near[f[v], k[v]] = True
    near = ndi.binary_dilation(near, iterations=1, structure=np.ones((2 * int(30 / step) + 3,) * 2))
    f, k = np.nonzero(near)
    d, i = cKDTree(p).query(np.stack([k * step, f * step], 1), workers=-1)
    t = np.clip((d - flat_plane[i]) / fade, 0, 1)
    t = t * t * (3 - 2 * t)
    r = z.copy()
    r[f, k] = np.where(t >= 1, z[f, k], (c[i] - SUNK_DEPTH) * (1 - t) + z[f, k] * t)
    return r


def embankment(z, step, others, own_routes, falls=0.75):
    """Under a street higher than the ridden one there is an embankment: the terrain rises to it and falls off to the sides, without encroaching on ours."""
    if not others or not own_routes:
        return z
    joint = lambda l: (
        cKDTree(np.concatenate([p for p, _, _ in l])),
        np.concatenate([y for _, y, _ in l]),
        np.concatenate([np.full(len(p), w / 2) for p, _, w in l]),
    )
    (to, rider, wo), (tp, yp, wp) = joint(others), joint(own_routes)
    q = to.data[tp.query(to.data)[0] < 60]
    if not len(q):
        return z
    near = np.zeros(z.shape, bool)
    f, k = (np.round(q[:, i] / step).astype(int) for i in (1, 0))
    v = (f >= 0) & (k >= 0) & (f < z.shape[0]) & (k < z.shape[1])
    near[f[v], k[v]] = True
    f, k = np.nonzero(ndi.binary_dilation(near, iterations=4))
    n = np.stack([k * step, f * step], 1).astype(float)
    d, i = to.query(n, workers=-1)
    e, j = tp.query(n, workers=-1)
    climbs = rider[i] - 0.25 - np.maximum(0, d - wo[i] - 1.0) * falls
    cap = yp[j] - 0.3 + np.maximum(0, e - wp[j] - 2.5) * 1.0  # next to ours, ours wins
    r = z.copy()
    r[f, k] = np.maximum(r[f, k], np.where(e > wp[j] + 1.5, np.minimum(climbs, cap), -1e9)).astype(z.dtype)
    return r


def clear_up(z, step, polylines):
    """Last pass: under the ridden roadway the terrain never pokes through, even if a higher one passes alongside."""
    r = z.copy()
    for p, c, w in polylines:
        f, k = np.floor(p[:, 1] / step).astype(int), np.floor(p[:, 0] / step).astype(int)
        for df in range(-1, 3):
            for dk in range(-1, 3):
                a, b = f + df, k + dk
                v = (a >= 0) & (b >= 0) & (a < z.shape[0]) & (b < z.shape[1])
                d = np.hypot(b * step - p[:, 0], a * step - p[:, 1])
                v &= d < w / 2 + step * 0.75
                np.minimum.at(r, (a[v], b[v]), (c[v] - SUNK_DEPTH * 0.6).astype(r.dtype))
    return r


def cutting(z, step, tracks_list, streets, middle=4.5, climbs=1.2, before=None):
    """Bedding in a road also raises the ground over a lower track passing alongside. Here its gap is given back, with the side slope
    of a cutting. Within 3 m of a roadway it is left alone: that would leave it in the air. `tracksList` and `streets`: [(points, elevations, width)].
    `before`: the terrain without the ridden road. On the far side of the track it wins: the embankment does not jump over the rails."""
    if not tracks_list:
        return z
    p, y = np.concatenate([a for a, _, _ in tracks_list]), np.concatenate([b for _, b, _ in tracks_list])
    near = np.zeros(z.shape, bool)
    f, k = (np.round(p[:, i] / step).astype(int) for i in (1, 0))
    v = (f >= 0) & (k >= 0) & (f < z.shape[0]) & (k < z.shape[1])
    near[f[v], k[v]] = True
    f, k = np.nonzero(ndi.binary_dilation(near, iterations=6))
    if not len(f):
        return z
    n = np.stack([k * step, f * step], 1).astype(float)
    d, i = cKDTree(p).query(n, workers=-1)
    cap = y[i] - 0.35 + np.maximum(0, d - middle) * climbs
    ensure_clear = d < 14
    if streets:
        q = np.concatenate([a for a, _, _ in streets])
        e, j = cKDTree(q).query(n, workers=-1)
        far = e > np.concatenate([np.full(len(a), w / 2) for a, _, w in streets])[j] + 3
        ensure_clear &= far
    r = z.copy()
    r[f, k] = np.where(ensure_clear, np.minimum(z[f, k], cap), z[f, k]).astype(z.dtype)
    if before is not None and streets:
        other = far & (d < 30) & (((n - p[i]) * (q[j] - p[i])).sum(1) < 0)
        r[f[other], k[other]] = np.minimum(r[f[other], k[other]], before[f[other], k[other]])
    return r


def _classify(aerial, lidar, n):
    """Woodland, meadow and scrub from orthophoto color and texture; water and houses, from the LiDAR map. Same as in the pilot."""
    from PIL import Image

    def downscale(a):
        return np.asarray(Image.fromarray(a.astype("float32")).resize((n[1], n[0]), Image.BOX))

    rgb = aerial.astype("float32") / 255
    light = rgb.mean(2)
    texture_map = np.sqrt(np.maximum(0, ndi.uniform_filter(light**2, 7) - ndi.uniform_filter(light, 7) ** 2))
    r, g, b = (downscale(ndi.uniform_filter(rgb[..., i], 5)) for i in range(3))
    light, texture_map = (r + g + b) / 3, downscale(texture_map)
    green = (2 * g - r - b) / (r + g + b + 1e-3)
    woodland = ((light < 0.33) & (g >= r * 0.98)) | ((light < 0.40) & (texture_map > 0.055) & (g > r))
    meadow = ~woodland & (green > 0.035) & (texture_map < 0.05) & (light > 0.33)
    cover_grid = np.full(n, SCRUB, "uint8")
    cover_grid[meadow] = MEADOW
    cover_grid[woodland] = WOODLAND
    forest = ndi.median_filter((cover_grid == WOODLAND).astype("uint8"), 5).astype(bool)
    cover_grid[forest] = WOODLAND
    cover_grid[~forest & (cover_grid == WOODLAND)] = SCRUB
    if lidar is not None:
        li = np.stack([downscale(lidar[..., i]) for i in range(3)], 2)
        water = (li[..., 2] > li[..., 0] + 45) & (li[..., 2] > 150)
        house = (li[..., 0] > li[..., 1] + 45) & (li[..., 0] > li[..., 2] + 35)
        cover_grid[ndi.binary_opening(water, iterations=1)] = WATER
        cover_grid[house] = BUILT_UP
    return cover_grid


def land_cover(aerial, lidar=None, step=2.5, block=2000, edge=40):
    """By blocks with a margin, to avoid needing the whole area in memory at once. `lidar` may be None outside Spain."""
    H, W = aerial.shape[:2]
    out = np.zeros((round(H / step), round(W / step)), "uint8")
    for y in range(0, H, block):
        for x in range(0, W, block):
            y0, x0, y1, x1 = max(0, y - edge), max(0, x - edge), min(H, y + block + edge), min(W, x + block + edge)
            li_slice = None if lidar is None else lidar[y0 // 2 : y1 // 2, x0 // 2 : x1 // 2]
            c = _classify(aerial[y0:y1, x0:x1], li_slice, (round((y1 - y0) / step), round((x1 - x0) / step)))
            a, b = round((y - y0) / step), round((x - x0) / step)
            f, k = round(y / step), round(x / step)
            n, m = round((min(H, y + block) - y) / step), round((min(W, x + block) - x) / step)
            out[f : f + n, k : k + m] = c[a : a + n, b : b + m]
    return out


def _distance_field(shape, step, polylines):
    """Meters from each cell to the nearest line, minus its half width."""
    d = np.full(shape, 1e6, "float32")
    for width in sorted({w for _, w in polylines}):
        m = np.ones(shape, bool)
        for p, w in polylines:
            if w != width or len(p) < 2:
                continue
            s = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
            x = np.arange(0, s[-1] + step / 2, step / 2)
            f, k = (np.floor(np.interp(x, s, p[:, i]) / step).astype(int) for i in (1, 0))
            v = (f >= 0) & (k >= 0) & (f < shape[0]) & (k < shape[1])
            m[f[v], k[v]] = False
        if not m.all():
            d = np.minimum(d, ndi.distance_transform_edt(m).astype("float32") * step - width / 2)
    return d


def mark_up(cover_grid, step, streets, tracks_list, plants):
    """The map wins over the orthophoto: houses, roadways and a treeless edge along every road."""
    from PIL import Image, ImageDraw

    r = cover_grid.copy()
    im = Image.new("L", (cover_grid.shape[1], cover_grid.shape[0]))
    dib = ImageDraw.Draw(im)
    for p in plants:
        dib.polygon([(x / step, y / step) for x, y in p], fill=1)
    r[np.asarray(im) > 0] = BUILT_UP
    trees = np.isin(r, (MEADOW, WOODLAND, SCRUB))
    dv = _distance_field(cover_grid.shape, step, tracks_list) if tracks_list else None
    if dv is not None:
        r[(dv < 4) & trees] = VERGE
    d = _distance_field(cover_grid.shape, step, streets)
    r[(d < 5.5) & trees] = VERGE
    # Between the roadway and the facades there is sidewalk or forecourt, not meadow.
    house = np.asarray(im) > 0
    if house.any():
        r[(ndi.distance_transform_edt(~house) * step < 6) & (d < 14) & np.isin(r, (MEADOW, WOODLAND, SCRUB, VERGE))] = BUILT_UP
        # In the town center, whatever the photo does not show as green is sidewalk, courtyard or asphalt: house shadows made it pass for grass.
        hull = ndi.uniform_filter(house.astype("float32"), round(62 / step), mode="constant") > 0.2
        r[hull & (d < 25) & (cover_grid != MEADOW) & np.isin(r, (WOODLAND, SCRUB, VERGE))] = BUILT_UP
    r[d < 0.2] = ROADWAY
    return r


def paved_areas(osm_elements, to_meters):
    """Outlines of what the map knows to be paved: parking lots, squares, gas stations and hard courts."""
    out = []
    # Of an outline split into several lines, those that close on their own count.
    is_loose = [
        {"type": "way", "tags": e.get("tags", {}), "geometry": m["geometry"]}
        for e in osm_elements
        if e["type"] == "relation"
        for m in e.get("members", [])
        if m.get("role") == "outer" and m.get("geometry")
    ]
    for e in [*osm_elements, *is_loose]:
        t, g = e.get("tags", {}), e.get("geometry", [])
        if (
            e["type"] != "way"
            or len(g) < 4
            or (g[0]["lon"], g[0]["lat"]) != (g[-1]["lon"], g[-1]["lat"])
            or t.get("surface") in ("grass", "ground", "dirt", "unpaved", "earth", "sand")
        ):
            continue
        if (
            t.get("amenity") in ("parking", "parking_space", "fuel")
            and t.get("parking") != "underground"
            or t.get("place") == "square"
            and t.get("leisure") not in ("park", "garden")
            and t.get("landuse") != "grass"
            or t.get("leisure") == "pitch"
            and t.get("surface") in ("asphalt", "concrete")
            or t.get("highway") in ("pedestrian", "footway", "living_street", "service")
            and (t.get("area") == "yes" or t["highway"] == "pedestrian")
            or "area:highway" in t
        ):
            out.append(to_meters(g))
    return out


def pave(cover_grid, step, shorelines, green_areas=()):
    """Within those outlines there is no meadow, except in any gardens inside them. Trees the laser saw stay."""
    from PIL import Image, ImageDraw

    if not len(shorelines):
        return cover_grid
    im = Image.new("L", (cover_grid.shape[1], cover_grid.shape[0]))
    for items, v in ((shorelines, 1), (green_areas, 0)):
        for p in items:
            ImageDraw.Draw(im).polygon([(x / step, y / step) for x, y in p], fill=v)
    return np.where((np.asarray(im) > 0) & np.isin(cover_grid, (MEADOW, SCRUB, VERGE)), np.uint8(BUILT_UP), cover_grid)


def traffic_islands(cover_grid, step, shorelines):
    """Inside a roundabout there is grass, whatever the photo says."""
    from PIL import Image, ImageDraw

    im = Image.new("L", (cover_grid.shape[1], cover_grid.shape[0]))
    for p in shorelines:
        ImageDraw.Draw(im).polygon([(x / step, y / step) for x, y in p], fill=1)
    return np.where((np.asarray(im) > 0) & (cover_grid != ROADWAY), np.uint8(MEADOW), cover_grid)


def wet(cover_grid, step, shorelines, strips=(), dry_areas=()):
    """The map shore wins over the photo color. A bridge is still roadway."""
    from PIL import Image, ImageDraw

    if not len(shorelines) and not len(strips):
        return cover_grid
    im = Image.new("L", (cover_grid.shape[1], cover_grid.shape[0]))
    for p in shorelines:
        ImageDraw.Draw(im).polygon([(x / step, y / step) for x, y in p], fill=1)
    for p in dry_areas:  # islets and rocks
        ImageDraw.Draw(im).polygon([(x / step, y / step) for x, y in p], fill=0)
    m = np.asarray(im) > 0
    beside = ndi.binary_dilation(m, iterations=round(50 / step))  # farther than this the map has no shore: whatever the photo says stays
    for p in strips:  # rivers that are only a line in the map
        ImageDraw.Draw(im).line([(x / step, y / step) for x, y in p], fill=1, width=round(16 / step))
    m |= (np.asarray(im) > 0) & ~beside  # where a shore is drawn, the shore wins
    dried = np.where((cover_grid == WATER) & ~m & beside, np.uint8(SCRUB), cover_grid)  # what the photo mistook for water
    return np.where(m & (cover_grid != ROADWAY), np.uint8(WATER), dried)


def shadow(z, step, canopies):
    """Direct sun from 0 to 255 with the mountains in the way. `canopies`: meters of trees over each node."""
    high = z + canopies
    light = np.ones(z.shape, "float32")
    dx, dy, climbs = math.sin(AZIMUTH), math.cos(AZIMUTH), math.tan(SUN_ELEVATION)
    roof, d = float(high.max()), step
    f, k = np.mgrid[0 : z.shape[0], 0 : z.shape[1]].astype("float32")
    base = z + 1
    low_part = float(z.min())
    while low_part + 1 + d * climbs < roof:
        h = ndi.map_coordinates(high, [f + dy * d / step, k + dx * d / step], order=0 if d > 60 else 1, mode="constant", cval=-1e4)
        missing = h - (base + d * climbs)
        light = np.minimum(light, 1 - (missing + 0.035 * d) / (0.07 * d))
        d += max(step, d * 0.045)
    return (np.clip(light, 0, 1) * 255).astype("uint8")


def flatten(z, step, streets, plants, near=14.0, house=7.0, cap=3.0):
    """Between the roadway and the facades the 5 m terrain model leaves spikes (arcades, walls): there the ground follows the street."""
    from PIL import Image, ImageDraw

    elevation = np.full(z.shape, np.nan, "float32")
    for p, y, _ in streets:
        f, k = np.round(p[:, 1] / step).astype(int), np.round(p[:, 0] / step).astype(int)
        v = (f >= 0) & (k >= 0) & (f < z.shape[0]) & (k < z.shape[1])
        elevation[f[v], k[v]] = np.asarray(y)[v]
    im = Image.new("L", (z.shape[1], z.shape[0]))
    dib = ImageDraw.Draw(im)
    for p in plants:
        dib.polygon([tuple(q) for q in np.asarray(p) / step], fill=1, outline=1)
    if np.isnan(elevation).all() or not im.getbbox():
        return z
    d, i = ndi.distance_transform_edt(np.isnan(elevation), return_indices=True)
    to_house = ndi.distance_transform_edt(np.asarray(im) == 0) * step
    # With two streets nearby at different heights the higher one wins: lowering to the other would leave it floating.
    raised = ndi.maximum_filter(np.where(np.isnan(elevation), -np.inf, elevation), size=2 * round(15 / step) + 1)
    street = np.where(np.isfinite(raised), raised, elevation[tuple(i)])
    spike = (d * step < near) & (to_house < house) & (z - street > 0.15) & (z - street < cap)
    return np.where(spike, street + 0.05, z).astype(z.dtype)
