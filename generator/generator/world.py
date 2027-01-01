"""Sources for anywhere outside Spain. The road is the ridden one; the scenery, approximate: no aerial photo, laser or land registry.

Relief: Terrain Tiles on AWS (in Europe, mostly the 30 m EU-DEM). What covers the ground: ESA WorldCover, 10 m (CC BY 4.0).
Houses, roads and water still come from OpenStreetMap. It is a default so that any ride works, not a portrait of the place: for that, the
maps of each country are needed (docs/add-your-country.md). Only rectangles rounded to kilometers are sent, never the track.
"""

import io
import math
from collections import OrderedDict

import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

from . import sources
from .profile import _smooth
from .sources import Box
from .species import BEECH, BIRCH, LAUREL, OAK, PINE, RIPARIAN
from .terrain import BUILT_UP, MEADOW, ROADWAY, SCRUB, WATER, WOODLAND

ATTRIBUTION = (
    "© OpenStreetMap contributors (ODbL) · Terrain Tiles: Mapzen, produced using Copernicus data and information funded by the European Union"
    " (EU-DEM), SRTM and GMTED2010 courtesy of the U.S. Geological Survey, and others · © ESA WorldCover project / Contains modified"
    " Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (CC BY 4.0) · Overture Maps Foundation"
)
NOTICE = "Outside Spain the scenery is approximate: to look like the real place it needs the maps of that country (docs/add-your-country.md)"
TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ZOOM, TILE = 13, 256
COVER = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{}_Map.tif"
COVER_PER_DEGREE = 12000
MAX_LATITUDE = 80


def zone(lonlat) -> int:
    """EPSG of the UTM zone the ride is in: meters are only meters near the middle of a zone."""
    lon, lat = np.asarray(lonlat, float).mean(0)
    if abs(lat) > MAX_LATITUDE:
        raise sources.NoData("There are no maps this close to the poles")
    return (32600 if lat >= 0 else 32700) + min(60, int((lon + 180) // 6) + 1)


def _lonlat_grid(bounds: Box, f, k, coarse=200.0):
    """Longitude and latitude of a grid of points. Converted every 200 m and interpolated in between: the error is millimeters."""
    from pyproj import Transformer

    y, x = (np.arange(0, v + 2 * coarse, coarse) for v in (bounds.high, bounds.width))
    lon, lat = Transformer.from_crs(bounds.crs, 4326, always_xy=True).transform(*np.meshgrid(bounds.x0 + x, bounds.y0 + y))
    at = np.meshgrid(np.asarray(f) / coarse, np.asarray(k) / coarse, indexing="ij")
    return [ndi.map_coordinates(v, at, order=1, mode="nearest") for v in (lon, lat)]


# ---------- relief ----------


def _heights(b: bytes) -> np.ndarray:
    """A Terrarium tile: meters split over red, green and blue."""
    from PIL import Image

    r, g, b = np.moveaxis(np.asarray(Image.open(io.BytesIO(b), formats=("PNG",)).convert("RGB"), "float64"), 2, 0)
    return r * 256 + g + b / 256 - 32768


def relief(bounds: Box, step: float = 5.0) -> np.ndarray:
    """Nodes every `step` meters, row 0 to the south, like `sources.relief`."""
    lon, lat = _lonlat_grid(bounds, np.arange(round(bounds.high / step) + 1) * step, np.arange(round(bounds.width / step) + 1) * step)
    n = 2**ZOOM * TILE
    x = (lon + 180) / 360 * n - 0.5
    y = (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n - 0.5
    del lon, lat
    x0, x1, y0, y1 = (int(v) for v in ((x.min() - 8) // TILE, (x.max() + 8) // TILE, (y.min() - 8) // TILE, (y.max() + 8) // TILE))
    m = np.empty(((y1 - y0 + 1) * TILE, (x1 - x0 + 1) * TILE), "float32")
    for i in range(y0, y1 + 1):
        for j in range(x0, x1 + 1):
            url = TILES.format(z=ZOOM, x=j % 2**ZOOM, y=i)
            b = sources._with_retries(lambda: sources.download(url, extension="png", valid=lambda b: b[:4] == b"\x89PNG"), "the relief")
            m[(i - y0) * TILE : (i - y0 + 1) * TILE, (j - x0) * TILE : (j - x0 + 1) * TILE] = _heights(b)
    # The data is coarser than the grid: without this its steps would show as terraces.
    m = ndi.gaussian_filter(m, 1.0)
    return ndi.map_coordinates(m, [y - y0 * TILE, x - x0 * TILE], order=3, mode="nearest", output="float32")


def follow_ride(z, step, p, alt, solid, reach=150.0, drift=3000.0, even=150.0):
    """The barometer knows the road better than a 30 m model: near the road, the ground moves to the height that was recorded.

    Without a recorded height, to that of the model evened out along the road. On a hillside the model does not see the shelf the road is cut
    into, and a hairpin came out with ramps of 35 %. Real climbs are longer than what is evened out.

    `p`: the ride on the grid, in meters. `solid`: where it rides on the ground, not on a bridge or in a tunnel. The slow difference between
    both, over kilometers, is left to the model: it is the barometer drifting with the weather, and out and back would not meet."""
    if solid.sum() < 20:
        return z
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    x = np.arange(0, d[-1], 10.0)
    if len(x) < 20:
        return z
    _, u = np.unique(d, return_index=True)
    q = np.stack([np.interp(x, d[u], p[u, i]) for i in (0, 1)], 1)
    ground = ndi.map_coordinates(z, [q[:, 1] / step, q[:, 0] / step], order=1, mode="nearest")
    keep = np.interp(x, d[u], solid[u].astype(float)) > 0.99
    if not keep.any():
        return z
    ground = np.interp(x, x[keep], ground[keep])  # under a bridge it is the valley, not the road
    if alt is None or np.ptp(alt) < 1:
        wants = _smooth(ndi.median_filter(ground, 5, mode="nearest"), even, 10.0)
    else:
        dif = np.interp(x, d[u][solid[u]], alt[u][solid[u]]) - ground
        wants = (
            ground + dif - ndi.gaussian_filter1d(ndi.median_filter(dif, min(len(x) | 1, 31), mode="nearest"), drift / 20, mode="nearest")
        )
    near = np.zeros(z.shape, bool)
    f, k = (np.clip(np.round(q[:, i] / step).astype(int), 0, n - 1) for i, n in ((1, z.shape[0]), (0, z.shape[1])))
    near[f[keep], k[keep]] = True
    away, kdtree, q, r = ndi.distance_transform_edt(~near) * step, cKDTree(q[keep]), q[keep], z.copy()
    # First the hillside and then, closer, what is left at the tips of the hairpins, where the two legs pull at each other.
    for reach in (reach, 45.0, 20.0):
        dif = wants[keep] - ndi.map_coordinates(r, [q[:, 1] / step, q[:, 0] / step], order=1, mode="nearest")
        f, k = np.nonzero(away < reach)
        # Averaged over the nearest points: where the ride passes twice, both count.
        e, i = kdtree.query(np.stack([k * step, f * step], 1), k=min(8, len(q)), workers=-1)
        e, i = e.reshape(len(f), -1), i.reshape(len(f), -1)
        w = 1 / (e + 5)
        t = np.clip(1 - e[:, 0] / reach, 0, 1)
        r[f, k] += ((dif[i] * w).sum(1) / w.sum(1) * t * t * (3 - 2 * t)).astype(z.dtype)
    return r


def calm_slopes(z, step, cover, cover_step, corner, clear=5.0, times=12):
    """Cutting a road into a 30 m hillside leaves teeth on the bank, between rock and grass. Steep ground away from roads, houses and water
    is relaxed until it is one slope. `corner`: row and column of `z` where `cover` starts."""
    n = round(step / cover_step)
    h, w = (v // n for v in cover.shape)
    firm = ndi.distance_transform_edt(~np.isin(cover, (ROADWAY, BUILT_UP, WATER))) * cover_step < clear
    r = z.copy()
    at = (slice(corner[0], corner[0] + h), slice(corner[1], corner[1] + w))
    q = r[at]
    steep = ndi.maximum_filter(np.hypot(*np.gradient(q, step)) > 0.45, 5)
    # Each node is the corner of four groups of cells: with one of them firm, it stays.
    firm = ndi.maximum_filter(firm[: h * n, : w * n].reshape(h, n, w, n).any((1, 3)), 2)
    loose = steep & ~firm
    loose[[0, 1, -2, -1]] = loose[:, [0, 1, -2, -1]] = False
    for _ in range(times):
        q[loose] = ndi.uniform_filter(q, 3, mode="nearest")[loose]
    return r


# ---------- what covers the ground ----------


class _Remote(io.RawIOBase):
    """A file on the internet read in pieces: each WorldCover map weighs tens of MB and only a corner is needed."""

    PIECE, KEPT = 1 << 18, 200

    def __init__(self, url):
        import requests

        self.url, self.at, self.pieces, self.net = url, 0, OrderedDict(), requests.Session()
        r = self.net.head(url, timeout=60)
        if r.status_code == 404:
            raise FileNotFoundError(url)  # open sea: that square has no map
        r.raise_for_status()
        self.size = int(r.headers["Content-Length"])

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.at

    def seek(self, to, whence=0):
        self.at = to + (0, self.at, self.size)[whence]
        return self.at

    def _piece(self, i):
        if i not in self.pieces:
            a = i * self.PIECE
            r = self.net.get(self.url, headers={"Range": f"bytes={a}-{min(self.size, a + self.PIECE) - 1}"}, timeout=60)
            if r.status_code != 206:
                raise RuntimeError(f"{r.status_code} asking for a piece")
            self.pieces[i] = r.content
            if len(self.pieces) > self.KEPT:
                self.pieces.popitem(last=False)
        return self.pieces[i]

    def read(self, n=-1):
        n = self.size - self.at if n is None or n < 0 else min(n, self.size - self.at)
        a, out = self.at, []
        for i in range(a // self.PIECE, (a + n - 1) // self.PIECE + 1 if n > 0 else 0):
            out.append(self._piece(i)[max(0, a - i * self.PIECE) : a + n - i * self.PIECE])
        self.at += max(0, n)
        return b"".join(out)

    def readinto(self, b):
        d = self.read(len(b))
        b[: len(d)] = d
        return len(d)


def _map_window(name, f0, f1, k0, k1) -> np.ndarray:
    """Rows and columns of one 3 by 3 degree map. 80, water, where there is none."""
    import tifffile

    out = np.full((f1 - f0, k1 - k0), 80, "uint8")
    try:
        remote = _Remote(COVER.format(name))
    except FileNotFoundError:
        return out
    with tifffile.TiffFile(remote) as t:
        g = t.pages[0]
        h, w = g.tilelength, g.tilewidth
        across = -(-g.imagewidth // w)
        for i in range(f0 // h, (f1 - 1) // h + 1):
            for j in range(k0 // w, (k1 - 1) // w + 1):
                n = i * across + j
                if not g.databytecounts[n]:
                    continue
                remote.seek(g.dataoffsets[n])
                d = np.asarray(g.decode(remote.read(g.databytecounts[n]), n)[0]).reshape(h, w)
                a, b, c, e = max(f0, i * h), min(f1, (i + 1) * h), max(k0, j * w), min(k1, (j + 1) * w)
                out[a - f0 : b - f0, c - k0 : e - k0] = d[a - i * h : b - i * h, c - j * w : e - j * w]
    return out


def _cover_classes(bounds: Box, step=10.0) -> np.ndarray:
    """WorldCover codes every 10 m, row 0 to the south."""
    key = sources._cache_key("worldcover", [bounds.x0, bounds.y0, bounds.x1, bounds.y1, bounds.crs], step)
    saved = sources.CACHE / f"{key}.cover.npy"
    if saved.exists():
        return np.load(saved)
    lon, lat = _lonlat_grid(
        bounds, (np.arange(round(bounds.high / step)) + 0.5) * step, (np.arange(round(bounds.width / step)) + 0.5) * step
    )
    out = np.zeros(lon.shape, "uint8")
    for la in range(math.floor(lat.min() / 3) * 3, math.floor(lat.max() / 3) * 3 + 1, 3):
        for lo in range(math.floor(lon.min() / 3) * 3, math.floor(lon.max() / 3) * 3 + 1, 3):
            v = (lat >= la) & (lat < la + 3) & (lon >= lo) & (lon < lo + 3)
            if not v.any():
                continue
            size = 3 * COVER_PER_DEGREE
            f = np.clip(((la + 3 - lat[v]) * COVER_PER_DEGREE).astype(int), 0, size - 1)
            k = np.clip(((lon[v] - lo) * COVER_PER_DEGREE).astype(int), 0, size - 1)
            name = f"{'N' if la >= 0 else 'S'}{abs(la):02d}{'E' if lo >= 0 else 'W'}{abs(lo):03d}"
            m = sources._with_retries(lambda: _map_window(name, f.min(), f.max() + 1, k.min(), k.max() + 1), "the land cover map")
            out[v] = m[f - f.min(), k - k.min()]
    sources.CACHE.mkdir(parents=True, exist_ok=True)
    part = saved.with_suffix(".part")
    with part.open("wb") as h:
        np.save(h, out)
    part.rename(saved)
    return out


# Trees, shrubs, grass, crops, town, bare, snow, water, wetland, mangrove and moss. The town is meadow: `terrain.mark_up` paves around houses.
TO_COVER = {
    10: WOODLAND,
    20: SCRUB,
    30: MEADOW,
    40: MEADOW,
    50: MEADOW,
    60: SCRUB,
    70: SCRUB,
    80: WATER,
    90: MEADOW,
    95: WOODLAND,
    100: SCRUB,
}
COLORS = {
    10: (52, 66, 38),
    20: (98, 100, 62),
    30: (104, 118, 62),
    40: (128, 126, 74),
    50: (118, 116, 100),
    60: (136, 130, 118),
    70: (214, 218, 222),
    80: (58, 78, 84),
    90: (88, 102, 62),
    95: (54, 70, 42),
    100: (122, 122, 92),
}


def _natural_edges(classes, scale, seed=1):
    """From squares of 10 m to soft outlines: each class is blurred and, in finer cells, the strongest wins. A little noise breaks the curves."""
    noise = ndi.gaussian_filter(np.random.default_rng(seed).normal(0, 1, [n * scale for n in classes.shape]), 2.0 * scale / 4).astype(
        "float32"
    )
    noise *= 0.12 / max(float(noise.std()), 1e-6)
    best, out = np.full(noise.shape, -1, "float32"), np.zeros(noise.shape, "uint8")
    for n, c in enumerate(np.unique(classes)):
        v = ndi.zoom(ndi.gaussian_filter((classes == c).astype("float32"), 0.7), scale, order=1, mode="nearest", grid_mode=True)
        v = np.where(v > 0.02, v + noise * (1 if n % 2 else -1) * (v < 0.98), 0)
        win = v > best
        best[win], out[win] = v[win], c
    return out


def ground(bounds: Box, step=2.5) -> tuple[np.ndarray, np.ndarray]:
    """(what grows in each cell of `step` meters, a made-up photo at 2 m per pixel for the color of the ground)."""
    fine = _natural_edges(_cover_classes(bounds), round(10 / step))
    cover = np.zeros(256, "uint8") + SCRUB
    for c, v in TO_COVER.items():
        cover[c] = v
    return cover[fine], _paint(fine, step, 2.0)


def far_photo(bounds: Box) -> np.ndarray:
    """10 m per pixel, for the mountains in the background."""
    return _paint(_cover_classes(bounds), 10.0, 10.0)


def _paint(classes, step, pixel):
    table = np.full((256, 3), COLORS[30], "float32")
    for c, rgb in COLORS.items():
        table[c] = rgb
    n = [round(v * step / pixel) for v in classes.shape]
    f, k = (np.minimum(((np.arange(m) + 0.5) * pixel / step).astype(int), c - 1) for m, c in zip(n, classes.shape))
    rgb = table[classes[np.ix_(f, k)]]
    random = np.random.default_rng(2)
    shade = np.zeros(n, "float32")
    for size, amount in ((120, 0.07), (25, 0.05)):  # fields and patches: a flat color looks like plastic
        small = ndi.gaussian_filter(random.normal(0, 1, [max(4, int(m * pixel / size) + 2) for m in n]), 0.8).astype("float32")
        big = ndi.zoom(small, [m / s for m, s in zip(n, small.shape)], order=1)[: n[0], : n[1]]
        shade += amount * big / max(float(big.std()), 1e-6)
    blurred = np.stack([ndi.gaussian_filter(rgb[..., i], 1.5) for i in range(3)], 2)
    return np.clip(blurred * (1 + shade[..., None]), 0, 255).astype("uint8")


# ---------- trees ----------

MIXES = [
    ((LAUREL, 4), (PINE, 4), (OAK, 2)),  # dry and warm
    ((OAK, 5), (BEECH, 2), (RIPARIAN, 2), (BIRCH, 1)),  # lowland
    ((BEECH, 5), (PINE, 4), (BIRCH, 1)),  # mid slope
    ((PINE, 8), (BIRCH, 2)),  # high up, or far north
]


def forests(z, latitude: float) -> tuple[np.ndarray, list[tuple]]:
    """Like `species.forests`, from height alone. The belts drop about 110 m per degree towards the poles. Ours, and only a likeness: made for Europe."""
    height = z + (abs(latitude) - 45) * 110
    return np.digitize(height, (-180 if abs(latitude) < 43.5 else -1e9, 700, 1300)).astype("uint16") + 1, MIXES
