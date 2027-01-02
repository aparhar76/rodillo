"""Downloads for the area, cached in data/cache/. Only rectangles rounded to kilometers are sent, never the track.

Terrain, orthophoto and LiDAR map: IGN/CNIG (CC BY 4.0). Streets, railways, rivers and houses: OpenStreetMap (ODbL).
"""

import concurrent.futures
import hashlib
import io
import json
import math
import random
import re
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from functools import cache
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "data" / "cache"
ATTRIBUTION = "© OpenStreetMap contributors (ODbL) · © IGN/CNIG (CC BY 4.0) · © Dirección General del Catastro · © Ministerio para la Transición Ecológica y el Reto Demográfico · Overture Maps Foundation"
WCS = "https://servicios.idee.es/wcs-inspire/mdt"
WCS_HEIGHTS = "https://wcs-mds.idee.es/mds"
PNOA = "https://www.ign.es/wms-inspire/pnoa-ma"
PNOA_WMTS = "https://www.ign.es/wmts/pnoa-ma"
PNOA_WMTS_LAYER = "OI.OrthoimageCoverage"
PNOA_WMTS_TMS = "EPSG:25830"
LIDAR = "https://wms-mapa-lidar.idee.es/lidar"
OVERPASS = ("https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter")
USER_AGENT = "rodillo-route-generator/0.1 (+https://github.com/aparhar76/rodillo)"
REQUEST_DELAY = 0.6  # polite minimum gap (s) between uncached dynamic WMS/WCS requests
WMTS_TILE_DELAY = 0.15  # lighter gap (s) between uncached static WMTS tile requests
RETRY_STATUSES = {429, 500, 502, 503, 504}
NON_RETRYABLE_STATUSES = {400, 401, 403, 404, 405, 410, 422}
MAX_WMS_SUBDIVIDE_PX = 2000  # subdivide failing cells larger than 2000x2000 px into 4 quadrants
HIGHWAY_TYPES = (
    "motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|pedestrian|cycleway|path|track|footway"
    "|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link"
)
FILTERS = (
    f'way["highway"~"^({HIGHWAY_TYPES})$"]',
    'way["railway"~"^(rail|narrow_gauge)$"]',
    'way["waterway"~"^(river|stream)$"]',
    'way["building"]',
    'node["place"~"^(town|village|hamlet|suburb)$"]',
    'node["highway"="milestone"]',
    'way["landuse"]',
    'way["natural"]',
    'way["power"~"^(line|minor_line)$"]',
    'way["barrier"~"^(wall|retaining_wall|guard_rail)$"]',
)
# What makes a place recognizable: street furniture, lone trees, fences, mine headframes and water with its shore.
DETAIL_FILTERS = (
    'node["highway"~"^(street_lamp|crossing|traffic_signals|stop|give_way|bus_stop)$"]',
    'node["natural"="tree"]',
    'node["power"~"^(tower|pole)$"]',
    'way["barrier"]',
    'nwr["man_made"]',
    'nwr["historic"]',
    'nwr["amenity"]',
    'way["leisure"]',
    'nwr["shop"]',
    'nwr["tourism"]',
    'way["bridge"]',
    'way["area:highway"]',
    'nwr["railway"~"^(station|halt|platform|level_crossing|signal_box)$"]',
    'relation["natural"="water"]',
    'relation["natural"="wood"]',
    'relation["landuse"]',
    'relation["building"]',
)
# Kept separate, to avoid downloading everything above again.
SQUARE_FILTERS = (
    'way["place"="square"]',
    'relation["place"="square"]',
    'way["highway"="pedestrian"]["area"="yes"]',
    'relation["highway"="pedestrian"]',
)
PHOTO_CELL, OSM_CELL, RELIEF_CELL = 4000, 3000, 6000
MB = {"relief": 0.081, "orthophoto": 0.70, "lidar": 0.25, "osm": 0.05}  # per km², measured on the pilot kilometer


class NoData(Exception):
    """Failure that is shown to the person as is."""


@dataclass(frozen=True)
class Box:
    """In meters, in the UTM zone of `crs`: EPSG:25830 in Spain."""

    x0: float
    y0: float
    x1: float
    y1: float
    crs: int = 25830

    @property
    def width(self):
        return self.x1 - self.x0

    @property
    def high(self):
        return self.y1 - self.y0

    @property
    def km2(self):
        return self.width * self.high / 1e6

    def grid_cells(self, side):
        """All those in the rectangle, including those the route does not pass through: requesting only those would draw the track."""
        for y in np.arange(self.y0, self.y1, side):
            for x in np.arange(self.x0, self.x1, side):
                yield Box(float(x), float(y), float(min(x + side, self.x1)), float(min(y + side, self.y1)), self.crs)


def to_utm(lonlat, crs: int = 25830):
    return np.stack(_transformer(4326, crs).transform(*np.asarray(lonlat).T), 1)


@cache
def _transformer(source: int, target: int):
    from pyproj import Transformer

    return Transformer.from_crs(source, target, always_xy=True)


def change_crs(p, source: int, target: int) -> np.ndarray:
    """The x and y of `p` in another system: Catalonia and the Balearic Islands publish some data in UTM zone 31 (EPSG:25831)."""
    p = np.asarray(p, float)
    return p if source == target else np.stack(_transformer(source, target).transform(*p[:, :2].T), 1)


def in_ign_maps(lonlat) -> bool:
    """A rectangle: Portugal and the south of France are inside, but the IGN has nothing there."""
    lon, lat = np.asarray(lonlat).T
    return bool(lon.min() >= -9.6 and lon.max() <= 4.6 and lat.min() >= 35.7 and lat.max() <= 44)


def rectangle_area(lonlat, margin: float, crs: int = 25830) -> Box:
    if crs == 25830 and not in_ign_maps(lonlat):
        raise NoData("This area is not in the IGN maps")
    p = to_utm(lonlat, crs)
    a, b = p.min(0) - margin, p.max(0) + margin
    km = 1000
    return Box(*(math.floor(v / km) * km for v in a), *(math.ceil(v / km) * km for v in b), crs)


# ---------- network ----------


def _cache_key(url, params, data):
    return hashlib.sha1(json.dumps([url, params, data], sort_keys=True).encode()).hexdigest()[:16]


def _ca_bundle():
    """Catastro does not send its intermediate certificate (FNMT). It is added to the usual ones: the connection is still fully verified."""
    import certifi

    f = CACHE / "certificates.pem"
    CACHE.mkdir(parents=True, exist_ok=True)
    f.write_bytes(
        Path(certifi.where()).read_bytes()
        + b"\n"
        + b"".join(p.read_bytes() for p in sorted((Path(__file__).parent / "certificates").glob("*.pem")))
    )
    return str(f)


_SESSION = None
_last_request_at = 0.0


class _NonRetryableError(RuntimeError):
    """HTTP 4xx client error that retrying will not fix."""


class _HttpStatusError(RuntimeError):
    """HTTP error carrying status code and optional Retry-After delay."""

    def __init__(self, status_code: int, message: str, retry_after: float | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.retry_after = retry_after


def _session():
    global _SESSION
    if _SESSION is None:
        import requests
        from requests.adapters import HTTPAdapter

        s = requests.Session()
        s.headers.update({"User-Agent": USER_AGENT})
        adapter = HTTPAdapter(pool_connections=16, pool_maxsize=16)
        s.mount("https://", adapter)
        s.mount("http://", adapter)
        _SESSION = s
    return _SESSION


def _parse_retry_after(headers) -> float | None:
    if not headers:
        return None
    raw = headers.get("Retry-After") or headers.get("retry-after")
    if not raw:
        return None
    raw = str(raw).strip()
    try:
        return max(0.0, float(raw))
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0.0, (dt - datetime.now(timezone.utc)).total_seconds())
    except (TypeError, ValueError):
        return None


def _pace(delay: float):
    global _last_request_at
    if delay <= 0:
        return
    now = time.monotonic()
    wait = delay - (now - _last_request_at)
    if _last_request_at > 0 and wait > 0:
        time.sleep(wait)
    _last_request_at = time.monotonic()


def _error_summary(exc: Exception) -> str:
    if isinstance(exc, _HttpStatusError):
        return f"HTTP {exc.status_code}"
    text = str(exc).strip().replace("\n", " ")
    if len(text) > 120:
        text = text[:117] + "..."
    return f"{type(exc).__name__}: {text}" if text else type(exc).__name__


def _request(url, params, data):
    own = "catastro.hacienda.gob.es" in url
    return _session().request(
        "POST" if data else "GET",
        url,
        params=params,
        data=data,
        timeout=(20, 120),
        headers={"User-Agent": USER_AGENT},
        verify=_ca_bundle() if own else True,
    )


def _fetch_bytes(url, params=None, data=None, valid=lambda b: True) -> bytes:
    """Fetch into memory without writing individual tiles to data/cache/."""
    r = _request(url, params, data)
    headers = getattr(r, "headers", None)
    if r.status_code != 200:
        msg = f"HTTP {r.status_code} {r.content[:160]!r}"
        if r.status_code in NON_RETRYABLE_STATUSES:
            raise _NonRetryableError(msg)
        raise _HttpStatusError(r.status_code, msg, retry_after=_parse_retry_after(headers))
    if b"ExceptionReport" in r.content[:600]:
        raise RuntimeError(f"Service ExceptionReport: {r.content[:160]!r}")
    if not valid(r.content):
        raise RuntimeError(f"Invalid or incomplete response ({len(r.content)} bytes)")
    return r.content


def _download_cached(url, params=None, data=None, extension="bin", valid=lambda b: True, delay: float = 0.0) -> tuple[bytes, bool]:
    f = CACHE / f"{_cache_key(url, params, data)}.{extension}"
    if f.exists():
        return f.read_bytes(), True
    _pace(delay)
    content = _fetch_bytes(url, params, data, valid=valid)
    CACHE.mkdir(parents=True, exist_ok=True)
    t = f.with_suffix(".part")
    t.write_bytes(content)
    t.rename(f)  # a partial download is never left in the cache
    return content, False


def download(url, params=None, data=None, extension="bin", valid=lambda b: True):
    return _download_cached(url, params, data, extension=extension, valid=valid)[0]


def _retry_delay(attempt: int, exc: Exception) -> float:
    if isinstance(exc, _HttpStatusError) and exc.retry_after is not None:
        return min(120.0, max(1.0, exc.retry_after))
    base = min(90.0, 5.0 * (2**attempt))
    return min(90.0, base * random.uniform(0.8, 1.2))


def _with_retries(what, where, tries=6, log=None):
    for i in range(tries):
        try:
            return what()
        except _NonRetryableError as e:
            raise NoData(f"Could not download {where} ({_error_summary(e)}).") from e
        except Exception as e:
            reason = _error_summary(e)
            if i == tries - 1:
                raise NoData(f"Could not download {where} ({reason}). Try again: what is already downloaded is reused") from e
            delay = _retry_delay(i, e)
            if log:
                log(f"{where.capitalize()} failed ({reason}), retrying in {delay:.0f}s ({i + 1}/{tries})")
            time.sleep(delay)


# ---------- layers ----------


def fill_holes(z, cap=100, x0=0.0, y0=0.0, step=1.0):
    bad_value = ~np.isfinite(z) | (z < -100)
    if not bad_value.any():
        return z
    blobs, _ = ndi.label(bad_value)
    size = np.bincount(blobs.ravel())[1:]
    if size.max() > cap:
        f, c = ndi.center_of_mass(blobs == size.argmax() + 1)
        raise NoData(f"Missing relief at x {x0 + c * step:.0f}, y {y0 + f * step:.0f}: {size.max()} cells in a row")
    i = ndi.distance_transform_edt(bad_value, return_distances=False, return_indices=True)
    return z[tuple(i)]


def _relief_cell(c: Box, step, log=None):
    import tifffile

    p = [
        ("SERVICE", "WCS"),
        ("VERSION", "2.0.1"),
        ("REQUEST", "GetCoverage"),
        ("COVERAGEID", "Elevacion25830_5"),
        ("SUBSET", f"x({c.x0 - 10},{c.x1 + 10})"),
        ("SUBSET", f"y({c.y0 - 10},{c.y1 + 10})"),
        ("FORMAT", "image/tiff"),
    ]
    b, cached = _with_retries(
        lambda: _download_cached(WCS, p, extension="tif", delay=REQUEST_DELAY), "the relief", log=log
    )
    with tifffile.TiffFile(io.BytesIO(b)) as t:
        pag = t.pages[0]
        z = pag.asarray().astype("float32")
        px, py = pag.tags["ModelPixelScaleTag"].value[:2]
        _, _, _, offset_x, oy, _ = pag.tags["ModelTiepointTag"].value[:6]
    z = z[::-1]
    south, west = oy - (z.shape[0] - 0.5) * py, offset_x + 0.5 * px
    f, k = np.mgrid[0 : round(c.high / step) + 1, 0 : round(c.width / step) + 1] * step
    # Nearest neighbor where there is a gap, so the null value is not mixed with good elevations.
    z = np.where(np.isfinite(z) & (z > -100), z, np.nan)
    return (
        ndi.map_coordinates(z, [(f + c.y0 - south) / py, (k + c.x0 - west) / px], order=1, mode="nearest").astype("float32"),
        cached,
    )


def businesses(bounds: Box, crs_epsg: int | None = None) -> list[dict]:
    """Overture Maps bars and shops in the rectangle: name, class, location and confidence. Downloaded once and saved."""
    crs = crs_epsg if crs_epsg is not None else getattr(bounds, "crs", 25830)
    corners = [bounds.x0, bounds.y0, bounds.x1, bounds.y1]
    f = CACHE / f"{_cache_key('overture', corners, None if crs == 25830 else crs)}.businesses.json"
    if f.exists():
        return json.loads(f.read_text())

    def ask():
        import duckdb
        from pyproj import Transformer

        r = _request("https://overturemaps-us-west-2.s3.amazonaws.com/", {"list-type": "2", "prefix": "release/", "delimiter": "/"}, None)
        version = sorted(re.findall(r"<Prefix>release/([^/<]+)/</Prefix>", r.text))[-1]
        lon, lat = Transformer.from_crs(crs, 4326, always_xy=True).transform(
            [bounds.x0, bounds.x1, bounds.x0, bounds.x1], [bounds.y0, bounds.y0, bounds.y1, bounds.y1]
        )
        c = duckdb.connect()
        c.execute("install httpfs; load httpfs; set s3_region='us-west-2'")
        rows = c.execute(
            "select names.primary, taxonomy.primary, confidence, operating_status, bbox.xmin, bbox.ymin from read_parquet(?) where bbox.xmin between ? and ? and bbox.ymin between ? and ?",
            [f"s3://overturemaps-us-west-2/release/{version}/theme=places/type=place/*", min(lon), max(lon), min(lat), max(lat)],
        ).fetchall()
        return [dict(zip(("name", "category", "confidence", "state", "lon", "lat"), v)) for v in rows]

    out = _with_retries(ask, "the Overture businesses", 2)
    CACHE.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(out, ensure_ascii=False))
    return out


def house_heights(bounds: Box, step: float = 2.5, layer: str = "mdsn_e025") -> np.ndarray:
    """Meters above ground measured by IGN laser: buildings (`mdsn_e025`) or trees (`mdsn_v025`). Cell [0, 0] is the southwest one."""
    import tifffile

    out = np.zeros((round(bounds.high / step), round(bounds.width / step)), "float32")
    for c in bounds.grid_cells(RELIEF_CELL):
        p = [
            ("SERVICE", "WCS"),
            ("VERSION", "2.0.1"),
            ("REQUEST", "GetCoverage"),
            ("COVERAGEID", layer),
            ("SUBSET", f"x({c.x0 - 10},{c.x1 + 10})"),
            ("SUBSET", f"y({c.y0 - 10},{c.y1 + 10})"),
            ("FORMAT", "image/tiff"),
        ]
        b = _with_retries(
            lambda: download(WCS_HEIGHTS, p, extension="tif", valid=lambda b: b[:2] in (b"II", b"MM")), "the building heights"
        )
        with tifffile.TiffFile(io.BytesIO(b)) as t:
            pag = t.pages[0]
            z = pag.asarray().astype("float32")[::-1]
            px, py = pag.tags["ModelPixelScaleTag"].value[:2]
            _, _, _, offset_x, oy, _ = pag.tags["ModelTiepointTag"].value[:6]
        f, k = (np.arange(round(v / step)) * step + step / 2 for v in (c.high, c.width))
        i = np.clip(((f + c.y0 - (oy - z.shape[0] * py)) / py).astype(int), 0, z.shape[0] - 1)
        j = np.clip(((k + c.x0 - offset_x) / px).astype(int), 0, z.shape[1] - 1)
        a, b2 = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
        out[a : a + len(f), b2 : b2 + len(k)] = np.where((z > 0) & (z < 250), z, 0)[np.ix_(i, j)]
    return out


def relief(bounds: Box, step: float = 5.0, progress=None) -> np.ndarray:
    """Nodes every `step` meters. Row 0 is south."""
    z = np.full((round(bounds.high / step) + 1, round(bounds.width / step) + 1), np.nan, "float32")
    cells = list(bounds.grid_cells(RELIEF_CELL))
    for i, c in enumerate(cells):
        q, cached = _relief_cell(c, step, log=progress)
        if progress:
            progress(f"Relief, {i + 1} of {len(cells)}" + (" (cached)" if cached else ""))
        f, k = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
        z[f : f + q.shape[0], k : k + q.shape[1]] = q
    return fill_holes(z, x0=bounds.x0, y0=bounds.y0, step=step)


def _subdivide_box(c: Box) -> list[Box]:
    mx = c.x0 + round(c.width / 2)
    my = c.y0 + round(c.high / 2)
    return [
        Box(c.x0, c.y0, mx, my),
        Box(mx, c.y0, c.x1, my),
        Box(c.x0, my, mx, c.y1),
        Box(mx, my, c.x1, c.y1),
    ]


def _fetch_wms_cell(
    url, layer, c: Box, meters, image_format, name, progress=None, allow_subdivide=True, crs: str = "EPSG:25830"
) -> tuple[np.ndarray, bool]:
    from PIL import Image

    an, al = round(c.width / meters), round(c.high / meters)
    p = dict(
        SERVICE="WMS",
        VERSION="1.3.0",
        REQUEST="GetMap",
        LAYERS=layer,
        STYLES="",
        CRS=crs,
        BBOX=f"{c.x0:.1f},{c.y0:.1f},{c.x1:.1f},{c.y1:.1f}",
        WIDTH=an,
        HEIGHT=al,
        FORMAT=image_format,
    )

    def open_img(b):
        return Image.open(io.BytesIO(b), formats=("PNG", "JPEG"))

    def good(b, size=(an, al)):
        im = open_img(b)
        if im.size != size:  # checked before decompressing
            return False
        im.load()
        return True

    can_subdivide = allow_subdivide and max(an, al) > MAX_WMS_SUBDIVIDE_PX
    try:
        # Try fewer attempts on a large cell before subdividing into smaller 4 MP requests.
        b, cached = _with_retries(
            lambda: _download_cached(url, p, extension="img", valid=good, delay=REQUEST_DELAY),
            name,
            tries=2 if can_subdivide else 6,
            log=progress,
        )
        return np.asarray(open_img(b).convert("RGB"))[::-1], cached
    except NoData as exc:
        if not can_subdivide or "HTTP 400" in str(exc) or "HTTP 404" in str(exc):
            raise
        if progress:
            progress(f"{name.capitalize()} cell {an}x{al} failed, subdividing into 4 smaller requests...")
        out = np.zeros((al, an, 3), "uint8")
        all_cached = True
        for sub in _subdivide_box(c):
            if sub.width <= 0 or sub.high <= 0:
                continue
            sub_im, sub_cached = _fetch_wms_cell(
                url, layer, sub, meters, image_format, name, progress=progress, allow_subdivide=True, crs=crs
            )
            all_cached = all_cached and sub_cached
            sf, sk = round((sub.y0 - c.y0) / meters), round((sub.x0 - c.x0) / meters)
            out[sf : sf + sub_im.shape[0], sk : sk + sub_im.shape[1]] = sub_im
        return out, all_cached


def _fetch_map(url, layer, bounds, meters, image_format, name, progress=None, crs: str = "EPSG:25830"):
    out = np.zeros((round(bounds.high / meters), round(bounds.width / meters), 3), "uint8")
    cells = list(bounds.grid_cells(PHOTO_CELL * meters if meters > 2 else PHOTO_CELL))
    label = name.removeprefix("the ")
    label = label[:1].upper() + label[1:]
    for i, c in enumerate(cells):
        im, cached = _fetch_wms_cell(url, layer, c, meters, image_format, name, progress=progress, crs=crs)
        if progress:
            progress(f"{label}, {i + 1} of {len(cells)}" + (" (cached)" if cached else ""))
        f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
        out[f : f + im.shape[0], k : k + im.shape[1]] = im
    return out


def _parse_wmts_matrix_set(xml_bytes: bytes, tms_id: str = PNOA_WMTS_TMS) -> list[dict]:
    root = ET.fromstring(xml_bytes)
    strip = lambda tag: tag.split("}", 1)[-1]
    for tms in root.iter():
        if strip(tms.tag) != "TileMatrixSet":
            continue
        ident = next((ch.text.strip() for ch in tms if strip(ch.tag) == "Identifier" and ch.text), None)
        if ident != tms_id:
            continue
        matrices = []
        for tm in tms:
            if strip(tm.tag) != "TileMatrix":
                continue
            fields = {strip(ch.tag): (ch.text or "").strip() for ch in tm}
            tl = [float(v) for v in fields["TopLeftCorner"].split()]
            # Spain in EPSG:25830 has easting < 1.2M and northing ~3.9M-5.0M; handle either axis order
            # without swapping LV95 (EPSG:2056), where easting is ~2.4M-2.8M and northing ~1.0M-1.3M.
            ox, oy = (tl[1], tl[0]) if tl[0] > 3_500_000 and tl[1] < 2_000_000 else (tl[0], tl[1])
            scale = float(fields["ScaleDenominator"])
            tw, th = int(fields["TileWidth"]), int(fields["TileHeight"])
            res = scale * 0.00028  # OGC WMTS standard pixel size in meters
            matrices.append(
                {
                    "id": fields["Identifier"],
                    "res": res,
                    "origin_x": ox,
                    "origin_y": oy,
                    "tile_w": tw,
                    "tile_h": th,
                    "matrix_w": int(fields["MatrixWidth"]),
                    "matrix_h": int(fields["MatrixHeight"]),
                }
            )
        if matrices:
            return sorted(matrices, key=lambda m: m["res"], reverse=True)
    raise ValueError(f"TileMatrixSet {tms_id} not found in WMTS capabilities")


def _select_wmts_matrix(matrices: list[dict], meters: float) -> dict:
    # Prefer the level closest to `meters` in log-space within 1.35x resolution
    # (so IGN's ~1.19 m/px matrix is chosen for 1 m/px instead of dropping to ~0.60 m/px).
    candidates = [m for m in matrices if m["res"] <= meters * 1.35]
    pool = candidates if candidates else matrices
    return min(pool, key=lambda m: abs(math.log(m["res"] / meters)))


def _wmts_tile_range(box: Box, matrix: dict) -> tuple[int, int, int, int]:
    tw, th, res = matrix["tile_w"], matrix["tile_h"], matrix["res"]
    ox, oy = matrix["origin_x"], matrix["origin_y"]
    span_x, span_y = tw * res, th * res
    col_min = max(0, math.floor((box.x0 - ox) / span_x))
    col_max = min(matrix["matrix_w"] - 1, math.floor((box.x1 - 1e-6 - ox) / span_x))
    row_min = max(0, math.floor((oy - box.y1) / span_y))
    row_max = min(matrix["matrix_h"] - 1, math.floor((oy - (box.y0 + 1e-6)) / span_y))
    if col_max < col_min or row_max < row_min:
        raise ValueError("Requested bounds fall outside WMTS tile matrix extent")
    return row_min, row_max, col_min, col_max


def _wms_cell_cache_file(c: Box, meters: float) -> Path:
    an, al = round(c.width / meters), round(c.high / meters)
    p = dict(
        SERVICE="WMS",
        VERSION="1.3.0",
        REQUEST="GetMap",
        LAYERS=PNOA_WMTS_LAYER,
        STYLES="",
        CRS="EPSG:25830",
        BBOX=f"{c.x0:.1f},{c.y0:.1f},{c.x1:.1f},{c.y1:.1f}",
        WIDTH=an,
        HEIGHT=al,
        FORMAT="image/jpeg",
    )
    return CACHE / f"{_cache_key(PNOA, p, None)}.img"


def _fetch_wmts_orthophoto(bounds: Box, meters: float, progress=None, max_workers: int = 8) -> np.ndarray:
    from PIL import Image

    cap_params = dict(SERVICE="WMTS", REQUEST="GetCapabilities", VERSION="1.0.0")
    cap_xml, _ = _with_retries(
        lambda: _download_cached(PNOA_WMTS, cap_params, extension="xml", delay=0.0),
        "the WMTS capabilities",
        tries=3,
        log=progress,
    )
    matrix = _select_wmts_matrix(_parse_wmts_matrix_set(cap_xml, PNOA_WMTS_TMS), meters)
    tw, th, res = matrix["tile_w"], matrix["tile_h"], matrix["res"]
    ox, oy = matrix["origin_x"], matrix["origin_y"]
    span_x, span_y = tw * res, th * res

    cells = list(bounds.grid_cells(PHOTO_CELL * meters if meters > 2 else PHOTO_CELL))
    total_tiles = 0
    for c in cells:
        r0, r1, c0, c1 = _wmts_tile_range(c, matrix)
        total_tiles += (r1 - r0 + 1) * (c1 - c0 + 1)
    if progress:
        progress(f"Orthophoto (WMTS): matrix {matrix['id']} ({res:.2f} m/px), {total_tiles} tiles across {len(cells)} cells")

    def good_tile(b, size=(tw, th)):
        im = Image.open(io.BytesIO(b), formats=("JPEG", "PNG"))
        if im.size != size:
            return False
        im.load()
        return True

    def fetch_one(rc: tuple[int, int]):
        r, col = rc
        params = dict(
            SERVICE="WMTS",
            REQUEST="GetTile",
            VERSION="1.0.0",
            LAYER=PNOA_WMTS_LAYER,
            STYLE="default",
            TILEMATRIXSET=PNOA_WMTS_TMS,
            TILEMATRIX=matrix["id"],
            TILEROW=r,
            TILECOL=col,
            FORMAT="image/jpeg",
        )
        b = _with_retries(
            lambda: _fetch_bytes(PNOA_WMTS, params, valid=good_tile),
            f"orthophoto tile r={r} c={col}",
            tries=4,
            log=progress,
        )
        return r, col, b

    out = np.zeros((round(bounds.high / meters), round(bounds.width / meters), 3), "uint8")
    for i, c in enumerate(cells):
        an, al = round(c.width / meters), round(c.high / meters)
        cache_file = _wms_cell_cache_file(c, meters)
        if cache_file.exists():
            im = Image.open(io.BytesIO(cache_file.read_bytes()), formats=("JPEG", "PNG")).convert("RGB")
            if im.size == (an, al):
                arr = np.asarray(im, dtype="uint8")[::-1]
                f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
                out[f : f + al, k : k + an] = arr
                if progress:
                    progress(f"Orthophoto (WMTS), cell {i + 1} of {len(cells)} (cached)")
                continue

        row_min, row_max, col_min, col_max = _wmts_tile_range(c, matrix)
        tiles = [(r, col) for r in range(row_min, row_max + 1) for col in range(col_min, col_max + 1)]
        canvas = Image.new("RGB", ((col_max - col_min + 1) * tw, (row_max - row_min + 1) * th))
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
            for r, col, b in pool.map(fetch_one, tiles):
                tile_im = Image.open(io.BytesIO(b), formats=("JPEG", "PNG")).convert("RGB")
                canvas.paste(tile_im, ((col - col_min) * tw, (r - row_min) * th))

        grid_x0 = ox + col_min * span_x
        grid_y1 = oy - row_min * span_y
        crop_box = (
            (c.x0 - grid_x0) / res,
            (grid_y1 - c.y1) / res,
            (c.x1 - grid_x0) / res,
            (grid_y1 - c.y0) / res,
        )
        cell_im = canvas.crop(crop_box).resize((an, al), Image.Resampling.BILINEAR)
        buf = io.BytesIO()
        cell_im.save(buf, format="JPEG", quality=92)
        CACHE.mkdir(parents=True, exist_ok=True)
        tmp = cache_file.with_suffix(".part")
        tmp.write_bytes(buf.getvalue())
        tmp.rename(cache_file)

        f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
        out[f : f + al, k : k + an] = np.asarray(cell_im, dtype="uint8")[::-1]
        if progress:
            progress(f"Orthophoto (WMTS), cell {i + 1} of {len(cells)} ({len(tiles)} tiles)")

    return out


def orthophoto(bounds: Box, progress=None, use_wmts: bool = True) -> np.ndarray:
    """1 m per pixel, row 0 to the south. Uses IGN WMTS with WMS fallback."""
    if use_wmts:
        try:
            return _fetch_wmts_orthophoto(bounds, 1, progress=progress)
        except Exception as e:
            if progress:
                progress(f"WMTS unavailable ({_error_summary(e)}), falling back to WMS...")
    return _fetch_map(PNOA, "OI.OrthoimageCoverage", bounds, 1, "image/jpeg", "the orthophoto", progress=progress)


def far_orthophoto(bounds: Box, progress=None, use_wmts: bool = True) -> np.ndarray:
    """10 m per pixel, for the background mountains. Uses IGN WMTS with WMS fallback."""
    if use_wmts:
        try:
            return _fetch_wmts_orthophoto(bounds, 10, progress=progress)
        except Exception as e:
            if progress:
                progress(f"WMTS unavailable ({_error_summary(e)}), falling back to WMS...")
    return _fetch_map(PNOA, "OI.OrthoimageCoverage", bounds, 10, "image/jpeg", "the orthophoto", progress=progress)


def lidar(bounds: Box, progress=None) -> np.ndarray:
    """2 m per pixel, row 0 to the south."""
    return _fetch_map(LIDAR, "EL.GridCoverage", bounds, 2, "image/png", "the LiDAR map", progress=progress)


def _overpass_query(c: Box, parse_filters=FILTERS, crs_epsg: int | None = None):
    from pyproj import Transformer

    crs = crs_epsg if crs_epsg is not None else getattr(c, "crs", 25830)
    lon, lat = Transformer.from_crs(crs, 4326, always_xy=True).transform([c.x0, c.x1, c.x0, c.x1], [c.y0, c.y0, c.y1, c.y1])
    q = f"{min(lat):.4f},{min(lon):.4f},{max(lat):.4f},{max(lon):.4f}"
    return f"[out:json][timeout:90];({''.join(f'{f}({q});' for f in parse_filters)});out body geom;"


_BBOX = re.compile(r"\((-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\);")


def _osm_neighbors(query_text):
    """The same, if already downloaded for other routes in the area: the rectangle has to be fully covered."""
    s, o, n, e = map(float, _BBOX.search(query_text).groups())
    query_template, exists = _BBOX.sub("();", query_text), []
    for t in CACHE.glob("*.txt"):
        q = t.read_text().split("\n", 2)[-1].strip()
        if _BBOX.sub("();", q) == query_template and t.with_suffix(".json").exists():
            c = tuple(map(float, _BBOX.search(q).groups()))
            if c[0] < n and c[2] > s and c[1] < e and c[3] > o:
                exists.append((c, t.with_suffix(".json")))
    lat, lon = np.meshgrid(np.linspace(s, n, 40), np.linspace(o, e, 40))
    inside = np.zeros(lat.shape, bool)
    for (a, b, c, d), _ in exists:
        inside |= (lat >= a) & (lat <= c) & (lon >= b) & (lon <= d)
    if not exists or not inside.all():
        return None
    return [x for _, f in exists for x in json.loads(f.read_bytes())["elements"]]


_server_down = False


def _osm_from_extract(query_text):
    global _server_down
    from . import extract

    try:
        v = extract.run_query(query_text, tuple(map(float, _BBOX.search(query_text).groups())), CACHE / "osm", download)
    except Exception:
        return None
    _server_down = _server_down or v is not None
    return v


def _osm_cell(query_text, tries=12):
    if not (CACHE / f"{_cache_key('osm', None, query_text)}.json").exists() and (v := _osm_neighbors(query_text)):
        return v
    if _server_down and (v := _osm_from_extract(query_text)) is not None:
        return v
    for i in range(tries):
        url = OVERPASS[i % 2]
        # The cache does not distinguish servers: the same query is valid wherever it comes from.
        f = CACHE / f"{_cache_key('osm', None, query_text)}.json"
        if f.exists():
            return json.loads(f.read_bytes())["elements"]
        try:
            r = _request(url, None, {"data": query_text})
            if r.status_code == 200:
                d = json.loads(r.content)
                if "elements" in d and "error" not in str(d.get("remark", "")).lower():
                    CACHE.mkdir(parents=True, exist_ok=True)
                    f.write_bytes(r.content)
                    f.with_suffix(".txt").write_text(f"{datetime.now(timezone.utc).isoformat()}\n{url}\n{query_text}\n")
                    time.sleep(2)
                    return d["elements"]
            waiting = 30 if r.status_code in (429, 504) else 5
        except Exception:
            waiting = 5
        time.sleep(waiting)
        if (
            i >= 1 and (v := _osm_from_extract(query_text)) is not None
        ):  # on the second failure, stop insisting: the whole region, in one go
            return v
    raise NoData("OpenStreetMap is not responding. Try again in a few minutes: what is already downloaded is reused")


def osm(
    bounds: Box,
    progress=lambda n, total_count: None,
    parse_filters=FILTERS,
    remaining_count: list | None = None,
    crs_epsg: int = 25830,
) -> list[dict]:
    """With `remainingCount`, what cannot be downloaded does not stop the route: it is noted there and we carry on."""
    grid_cells, out = list(bounds.grid_cells(OSM_CELL)), {}
    for i, c in enumerate(grid_cells):
        progress(i, len(grid_cells))
        try:
            fetched = _osm_cell(_overpass_query(c, parse_filters, crs_epsg=crs_epsg), 12 if remaining_count is None else 2)
        except NoData:
            if remaining_count is None:
                raise
            remaining_count.append(i)
            continue
        for e in fetched:
            out[(e["type"], e["id"])] = e
    return list(out.values())


def estimate(near: Box, far: Box) -> dict:
    n = lambda c, side: sum(1 for _ in c.grid_cells(side))
    mb = far.km2 * MB["relief"] + near.km2 * (MB["orthophoto"] + MB["lidar"] + MB["osm"])
    return {"request_count": n(far, RELIEF_CELL) + 2 * n(near, PHOTO_CELL) + n(near, OSM_CELL), "mb": round(mb)}
