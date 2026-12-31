"""Country data providers for route generation.

Each provider supplies projected coordinate transforms (in meters), elevation, orthophotos,
optional LiDAR classification, buildings, doorways, heights, forest species and roadside edges.
Spain (EPSG:25830) preserves all existing behavior and cache keys unchanged.
France (EPSG:2154) uses IGN Géoplateforme (https://data.geopf.fr/, Licence Ouverte 2.0).
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import io
import json
import math
from abc import ABC, abstractmethod

import numpy as np

from . import sources

FR_WMS = "https://data.geopf.fr/wms-r/wms"
FR_WMTS = "https://data.geopf.fr/wmts"
FR_WFS = "https://data.geopf.fr/wfs/ows"
FR_RELIEF_LAYER = "ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES"
FR_ORTHO_LAYER = "ORTHOIMAGERY.ORTHOPHOTOS"
FR_LIDAR_MNH_LAYER = "IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93"
FR_BUILDING_TYPE = "BDTOPO_V3:batiment"
FR_RELIEF_CELL = 4000
FR_WFS_PAGE = 5000

FR_USAGE_MAP = {
    "résidentiel": "dwelling",
    "industriel": "industrial",
    "agricole": "agricultural",
    "commercial et services": "commerce",
    "sportif": "civic",
    "religieux": "church",
    "enseignement": "civic",
    "annexe": "garage",
    "indifférencié": "dwelling",
}


class Provider(ABC):
    """Base contract implemented by each supported country."""

    code: str
    name: str
    crs_epsg: int
    lon_bounds: tuple[float, float]
    lat_bounds: tuple[float, float]
    attribution: str

    def contains_point(self, lon: float, lat: float) -> bool:
        return self.lon_bounds[0] <= lon <= self.lon_bounds[1] and self.lat_bounds[0] <= lat <= self.lat_bounds[1]

    def contains_track(self, lonlat) -> bool:
        arr = np.asarray(lonlat)
        lon, lat = arr[:, 0], arr[:, 1]
        return (
            lon.min() >= self.lon_bounds[0]
            and lon.max() <= self.lon_bounds[1]
            and lat.min() >= self.lat_bounds[0]
            and lat.max() <= self.lat_bounds[1]
        )

    def fraction_inside(self, lonlat) -> float:
        arr = np.asarray(lonlat)
        lon, lat = arr[:, 0], arr[:, 1]
        inside = (
            (lon >= self.lon_bounds[0])
            & (lon <= self.lon_bounds[1])
            & (lat >= self.lat_bounds[0])
            & (lat <= self.lat_bounds[1])
        )
        return float(inside.mean()) if len(arr) else 0.0

    def to_projected(self, lonlat) -> np.ndarray:
        from pyproj import Transformer

        arr = np.asarray(lonlat)
        x, y = Transformer.from_crs(4326, self.crs_epsg, always_xy=True).transform(arr[:, 0], arr[:, 1])
        return np.stack([x, y], 1)

    def to_wgs84(self, xy) -> tuple[np.ndarray, np.ndarray]:
        from pyproj import Transformer

        arr = np.asarray(xy)
        lon, lat = Transformer.from_crs(self.crs_epsg, 4326, always_xy=True).transform(arr[:, 0], arr[:, 1])
        return lon, lat

    def rectangle_area(self, lonlat, margin: float) -> sources.Box:
        p = self.to_projected(lonlat)
        a, b = p.min(0) - margin, p.max(0) + margin
        km = 1000
        return sources.Box(*(math.floor(v / km) * km for v in a), *(math.ceil(v / km) * km for v in b))

    @abstractmethod
    def relief(self, bounds: sources.Box, step: float = 5.0, progress=None) -> np.ndarray: ...

    @abstractmethod
    def orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray: ...

    @abstractmethod
    def far_orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray: ...

    def lidar_classification(self, bounds: sources.Box, progress=None) -> np.ndarray | None:
        return None

    def buildings(self, bounds: sources.Box, progress=None) -> list[dict]:
        raise sources.NoData(f"Cadastral buildings are not available for {self.name}")

    def doorways(self, bounds: sources.Box) -> list[dict]:
        raise sources.NoData(f"House doorways are not available for {self.name}")

    def house_heights(self, bounds: sources.Box, step: float = 2.5, kind: str = "buildings") -> np.ndarray:
        raise sources.NoData(f"Laser heights are not available for {self.name}")

    def forests(self, bounds: sources.Box):
        raise sources.NoData(f"Forest species map is not available for {self.name}")

    def edges(self, centerline_proj, progress=None) -> tuple[dict | None, list]:
        return None, []


class SpainProvider(Provider):
    """Spain (EPSG:25830): delegates directly to existing IGN/CNIG, Catastro, MITECO and local LiDAR helpers."""

    code = "es"
    name = "Spain"
    crs_epsg = 25830
    lon_bounds = (-9.6, 4.6)
    lat_bounds = (35.7, 44.0)
    attribution = sources.ATTRIBUTION

    def to_projected(self, lonlat) -> np.ndarray:
        return sources.to_utm(lonlat)

    def rectangle_area(self, lonlat, margin: float) -> sources.Box:
        return sources.rectangle_area(lonlat, margin)

    def relief(self, bounds: sources.Box, step: float = 5.0, progress=None) -> np.ndarray:
        return sources.relief(bounds, step, progress=progress)

    def orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray:
        return sources.orthophoto(bounds, progress=progress)

    def far_orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray:
        return sources.far_orthophoto(bounds, progress=progress)

    def lidar_classification(self, bounds: sources.Box, progress=None) -> np.ndarray | None:
        return sources.lidar(bounds, progress=progress)

    def buildings(self, bounds: sources.Box, progress=None) -> list[dict]:
        from . import cadastre

        return cadastre.buildings(bounds, progress or (lambda n: None))

    def doorways(self, bounds: sources.Box) -> list[dict]:
        from . import cadastre

        return cadastre.doorways(bounds)

    def house_heights(self, bounds: sources.Box, step: float = 2.5, kind: str = "buildings") -> np.ndarray:
        layer = "mdsn_v025" if kind == "canopy" else "mdsn_e025"
        return sources.house_heights(bounds, step=step, layer=layer)

    def forests(self, bounds: sources.Box):
        from . import species

        return species.forests(bounds)

    def edges(self, centerline_proj, progress=None) -> tuple[dict | None, list]:
        from . import edges

        return edges.read(centerline_proj, progress=progress or (lambda i, n: None))


def _parse_geotiff_south_up(tif_bytes: bytes, target_rows: int, target_cols: int) -> np.ndarray:
    """Parse a north-up Float32 GeoTIFF returned by IGN Géoplateforme WMS and resample to south-up (row 0 = south)."""
    import tifffile
    from scipy import ndimage as ndi

    with tifffile.TiffFile(io.BytesIO(tif_bytes)) as t:
        z = t.pages[0].asarray().astype("float32")
    if z.ndim == 3:
        z = z[..., 0]
    # Flip north-up GeoTIFF to row 0 = south and mask IGN nodata (-99999, NaN, inf).
    z = z[::-1]
    z = np.where(np.isfinite(z) & (z > -100.0), z, np.nan)
    if z.shape == (target_rows, target_cols):
        return z
    ry = np.linspace(0, z.shape[0] - 1, target_rows)
    rx = np.linspace(0, z.shape[1] - 1, target_cols)
    f, k = np.meshgrid(ry, rx, indexing="ij")
    return ndi.map_coordinates(z, [f, k], order=1, mode="nearest").astype("float32")


def _fr_wms_geotiff_params(layer: str, c: sources.Box, width: int, height: int) -> dict:
    return dict(
        SERVICE="WMS",
        VERSION="1.3.0",
        REQUEST="GetMap",
        LAYERS=layer,
        STYLES="",
        CRS="EPSG:2154",
        BBOX=f"{c.x0:.1f},{c.y0:.1f},{c.x1:.1f},{c.y1:.1f}",
        WIDTH=width,
        HEIGHT=height,
        FORMAT="image/geotiff",
    )


def _fr_ortho_cell_cache_file(c: sources.Box, meters: float):
    an, al = round(c.width / meters), round(c.high / meters)
    p = dict(
        SERVICE="WMS",
        VERSION="1.3.0",
        REQUEST="GetMap",
        LAYERS=FR_ORTHO_LAYER,
        STYLES="",
        CRS="EPSG:2154",
        BBOX=f"{c.x0:.1f},{c.y0:.1f},{c.x1:.1f},{c.y1:.1f}",
        WIDTH=an,
        HEIGHT=al,
        FORMAT="image/jpeg",
    )
    return sources.CACHE / f"{sources._cache_key(FR_WMS, p, None)}.img"


def _mercator_tile_bounds(x0: float, y0: float, x1: float, y1: float, zoom: int) -> tuple[int, int, int, int]:
    origin = 20037508.342789244
    span = (2.0 * origin) / (2**zoom)
    n = 2**zoom
    col_min = max(0, min(n - 1, math.floor((x0 + origin) / span)))
    col_max = max(0, min(n - 1, math.floor((x1 - 1e-6 + origin) / span)))
    row_min = max(0, min(n - 1, math.floor((origin - y1) / span)))
    row_max = max(0, min(n - 1, math.floor((origin - (y0 + 1e-6)) / span)))
    return row_min, row_max, col_min, col_max


def _choose_pm_zoom(meters: float, lat_deg: float) -> int:
    # 1 pixel at Web Mercator zoom z is (156543.033928 * cos(lat)) / 2^z ground meters.
    lat_scale = max(0.2, math.cos(math.radians(lat_deg)))
    base = 156543.03392804097 * lat_scale
    candidates = [z for z in range(6, 20) if base / (2**z) <= meters * 1.35]
    pool = candidates if candidates else list(range(6, 20))
    return min(pool, key=lambda z: abs(math.log((base / (2**z)) / meters)))


def _fetch_fr_wmts_orthophoto(bounds: sources.Box, meters: float, progress=None, max_workers: int = 8) -> np.ndarray:
    """Fetch IGN Géoplateforme WMTS tiles in PM (EPSG:3857), warp to EPSG:2154, and cache stitched 4 km cells."""
    from PIL import Image
    from pyproj import Transformer
    from scipy import ndimage as ndi

    to_3857 = Transformer.from_crs(2154, 3857, always_xy=True)
    to_4326 = Transformer.from_crs(2154, 4326, always_xy=True)
    _, mid_lat = to_4326.transform((bounds.x0 + bounds.x1) / 2, (bounds.y0 + bounds.y1) / 2)
    zoom = _choose_pm_zoom(meters, float(mid_lat))
    origin = 20037508.342789244
    tile_px = 256
    span = (2.0 * origin) / (2**zoom)
    px_res = span / tile_px

    cells = list(bounds.grid_cells(sources.PHOTO_CELL * meters if meters > 2 else sources.PHOTO_CELL))
    if progress:
        ground_res = px_res * math.cos(math.radians(float(mid_lat)))
        progress(f"Orthophoto (France WMTS): PM zoom {zoom} (~{ground_res:.2f} m/px), {len(cells)} cells")

    def good_tile(b):
        im = Image.open(io.BytesIO(b), formats=("JPEG", "PNG"))
        if im.size != (tile_px, tile_px):
            return False
        im.load()
        return True

    def fetch_tile(rc: tuple[int, int]):
        r, col = rc
        params = dict(
            SERVICE="WMTS",
            REQUEST="GetTile",
            VERSION="1.0.0",
            LAYER=FR_ORTHO_LAYER,
            STYLE="normal",
            TILEMATRIXSET="PM",
            TILEMATRIX=str(zoom),
            TILEROW=r,
            TILECOL=col,
            FORMAT="image/jpeg",
        )
        b = sources._with_retries(
            lambda: sources._fetch_bytes(FR_WMTS, params, valid=good_tile),
            f"France orthophoto tile z={zoom} r={r} c={col}",
            tries=4,
            log=progress,
        )
        return r, col, b

    out = np.zeros((round(bounds.high / meters), round(bounds.width / meters), 3), "uint8")
    for i, c in enumerate(cells):
        an, al = round(c.width / meters), round(c.high / meters)
        cache_file = _fr_ortho_cell_cache_file(c, meters)
        if cache_file.exists():
            im = Image.open(io.BytesIO(cache_file.read_bytes()), formats=("JPEG", "PNG")).convert("RGB")
            if im.size == (an, al):
                f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
                out[f : f + al, k : k + an] = np.asarray(im, dtype="uint8")[::-1]
                if progress:
                    progress(f"Orthophoto (France WMTS), cell {i + 1} of {len(cells)} (cached)")
                continue

        # Project cell perimeter to EPSG:3857 to find all covering Web Mercator tiles.
        xs = np.array([c.x0, c.x1, c.x0, c.x1])
        ys = np.array([c.y0, c.y0, c.y1, c.y1])
        mx, my = to_3857.transform(xs, ys)
        row_min, row_max, col_min, col_max = _mercator_tile_bounds(float(mx.min()), float(my.min()), float(mx.max()), float(my.max()), zoom)
        tiles = [(r, col) for r in range(row_min, row_max + 1) for col in range(col_min, col_max + 1)]
        canvas = Image.new("RGB", ((col_max - col_min + 1) * tile_px, (row_max - row_min + 1) * tile_px))
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
            for r, col, b in pool.map(fetch_tile, tiles):
                tile_im = Image.open(io.BytesIO(b), formats=("JPEG", "PNG")).convert("RGB")
                canvas.paste(tile_im, ((col - col_min) * tile_px, (r - row_min) * tile_px))

        # Warp stitched PM canvas into exact EPSG:2154 cell grid (north-up for JPEG cache, then flip south-up).
        canvas_arr = np.asarray(canvas, dtype="uint8")
        gx = np.linspace(c.x0 + meters * 0.5, c.x1 - meters * 0.5, an)
        gy = np.linspace(c.y1 - meters * 0.5, c.y0 + meters * 0.5, al)
        X, Y = np.meshgrid(gx, gy)
        MX, MY = to_3857.transform(X, Y)
        grid_x0 = -origin + col_min * span
        grid_y1 = origin - row_min * span
        src_col = np.clip((MX - grid_x0) / px_res - 0.5, 0, canvas_arr.shape[1] - 1)
        src_row = np.clip((grid_y1 - MY) / px_res - 0.5, 0, canvas_arr.shape[0] - 1)
        warped = np.stack(
            [ndi.map_coordinates(canvas_arr[..., ch], [src_row, src_col], order=1, mode="nearest") for ch in range(3)],
            axis=2,
        ).astype("uint8")

        buf = io.BytesIO()
        Image.fromarray(warped).save(buf, format="JPEG", quality=92)
        sources.CACHE.mkdir(parents=True, exist_ok=True)
        tmp = cache_file.with_suffix(".part")
        tmp.write_bytes(buf.getvalue())
        tmp.rename(cache_file)

        f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
        out[f : f + al, k : k + an] = warped[::-1]
        if progress:
            progress(f"Orthophoto (France WMTS), cell {i + 1} of {len(cells)} ({len(tiles)} tiles)")

    return out


def _map_bdtopo_buildings(features: list[dict], bounds: sources.Box) -> list[dict]:
    """Convert BD TOPO v3 WFS GeoJSON features into the house dict format expected by buildings.merge_houses()."""
    out = []
    for feat in features:
        geom = feat.get("geometry") or {}
        props = feat.get("properties") or {}
        gtype = geom.get("type")
        coords = geom.get("coordinates") or []
        if gtype == "Polygon":
            polys = [coords]
        elif gtype == "MultiPolygon":
            polys = coords
        else:
            continue
        fid = str(feat.get("id") or props.get("cleabs") or "")
        raw_floors = props.get("nombre_d_etages")
        raw_height = props.get("hauteur")
        try:
            floors = int(round(float(raw_floors))) if raw_floors not in (None, "") else 0
        except (TypeError, ValueError):
            floors = 0
        try:
            height = float(raw_height) if raw_height not in (None, "") else None
        except (TypeError, ValueError):
            height = None
        if floors <= 0 and height and height > 0:
            floors = max(1, round(height / 3.0))
        if floors <= 0:
            floors = 1
        floors = min(60, max(1, floors))

        usage_raw = str(props.get("usage_1") or "").strip().lower()
        usage = FR_USAGE_MAP.get(usage_raw, "dwelling")
        date_str = str(props.get("date_d_apparition") or "")
        year = int(date_str[:4]) if len(date_str) >= 4 and date_str[:4].isdigit() else 0

        for idx, poly in enumerate(polys):
            if not poly or not poly[0] or len(poly[0]) < 4:
                continue
            p = np.asarray(poly[0], dtype=float)[:, :2]
            if np.allclose(p[0], p[-1]):
                p = p[:-1]
            if len(p) < 3:
                continue
            c = p.mean(0)
            if not (bounds.x0 <= c[0] < bounds.x1 and bounds.y0 <= c[1] < bounds.y1):
                continue
            h_key = hashlib.sha1(f"{fid}-{idx}-{c[0]:.1f}-{c[1]:.1f}".encode()).hexdigest()
            entry = {
                "id": f"fr-{h_key[:10]}",
                "house": int(h_key[:7], 16),
                "footprint": p,
                "n": floors,
                "usage": usage,
                "year": year,
            }
            if height is not None and 0 < height < 250:
                entry["h"] = height
            out.append(entry)
    return out


class FranceProvider(Provider):
    """Metropolitan France & Corsica (EPSG:2154) using keyless IGN Géoplateforme (data.geopf.fr)."""

    code = "fr"
    name = "France"
    crs_epsg = 2154
    lon_bounds = (-5.3, 9.7)
    lat_bounds = (41.3, 51.2)
    attribution = "© OpenStreetMap contributors (ODbL) · © IGN France — Géoplateforme (Licence Ouverte 2.0) · Overture Maps Foundation"

    def relief(self, bounds: sources.Box, step: float = 5.0, progress=None) -> np.ndarray:
        z = np.full((round(bounds.high / step) + 1, round(bounds.width / step) + 1), np.nan, "float32")
        cells = list(bounds.grid_cells(FR_RELIEF_CELL))
        for i, c in enumerate(cells):
            rows = round(c.high / step) + 1
            cols = round(c.width / step) + 1
            p = _fr_wms_geotiff_params(FR_RELIEF_LAYER, c, cols, rows)
            b, cached = sources._with_retries(
                lambda: sources._download_cached(
                    FR_WMS,
                    p,
                    extension="tif",
                    valid=lambda raw: raw[:2] in (b"II", b"MM"),
                    delay=sources.REQUEST_DELAY,
                ),
                "the France relief",
                log=progress,
            )
            q = _parse_geotiff_south_up(b, rows, cols)
            f, k = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
            z[f : f + q.shape[0], k : k + q.shape[1]] = q
            if progress:
                progress(f"Relief, {i + 1} of {len(cells)}" + (" (cached)" if cached else ""))
        return sources.fill_holes(z, x0=bounds.x0, y0=bounds.y0, step=step)

    def orthophoto(self, bounds: sources.Box, progress=None, use_wmts: bool = True) -> np.ndarray:
        if use_wmts:
            try:
                return _fetch_fr_wmts_orthophoto(bounds, 1, progress=progress)
            except Exception as e:
                if progress:
                    progress(f"France WMTS unavailable ({sources._error_summary(e)}), falling back to WMS...")
        return sources._fetch_map(
            FR_WMS, FR_ORTHO_LAYER, bounds, 1, "image/jpeg", "the orthophoto", progress=progress, crs=f"EPSG:{self.crs_epsg}"
        )

    def far_orthophoto(self, bounds: sources.Box, progress=None, use_wmts: bool = True) -> np.ndarray:
        if use_wmts:
            try:
                return _fetch_fr_wmts_orthophoto(bounds, 10, progress=progress)
            except Exception as e:
                if progress:
                    progress(f"France WMTS unavailable ({sources._error_summary(e)}), falling back to WMS...")
        return sources._fetch_map(
            FR_WMS, FR_ORTHO_LAYER, bounds, 10, "image/jpeg", "the orthophoto", progress=progress, crs=f"EPSG:{self.crs_epsg}"
        )

    def buildings(self, bounds: sources.Box, progress=None) -> list[dict]:
        features = []
        cells = list(bounds.grid_cells(sources.OSM_CELL))
        for i, c in enumerate(cells):
            start_index = 0
            while True:
                params = dict(
                    SERVICE="WFS",
                    VERSION="2.0.0",
                    REQUEST="GetFeature",
                    TYPENAMES=FR_BUILDING_TYPE,
                    OUTPUTFORMAT="application/json",
                    SRSNAME="EPSG:2154",
                    BBOX=f"{c.x0:.1f},{c.y0:.1f},{c.x1:.1f},{c.y1:.1f},EPSG:2154",
                    COUNT=FR_WFS_PAGE,
                    STARTINDEX=start_index,
                )
                b, _ = sources._with_retries(
                    lambda: sources._download_cached(
                        FR_WFS,
                        params,
                        extension="json",
                        valid=lambda raw: b'"features"' in raw[:4000],
                        delay=sources.REQUEST_DELAY,
                    ),
                    "BD TOPO buildings",
                    tries=3,
                    log=progress,
                )
                page = json.loads(b).get("features") or []
                features.extend(page)
                if len(page) < FR_WFS_PAGE:
                    break
                start_index += FR_WFS_PAGE
            if progress:
                progress(f"BD TOPO buildings, {i + 1} of {len(cells)} ({len(features)} features)")
        return _map_bdtopo_buildings(features, bounds)

    def house_heights(self, bounds: sources.Box, step: float = 2.5, kind: str = "buildings") -> np.ndarray:
        out = np.zeros((round(bounds.high / step), round(bounds.width / step)), "float32")
        any_valid = False
        for c in bounds.grid_cells(FR_RELIEF_CELL):
            rows = round(c.high / step)
            cols = round(c.width / step)
            p = _fr_wms_geotiff_params(FR_LIDAR_MNH_LAYER, c, cols, rows)
            b, _ = sources._with_retries(
                lambda: sources._download_cached(
                    FR_WMS,
                    p,
                    extension="tif",
                    valid=lambda raw: raw[:2] in (b"II", b"MM"),
                    delay=sources.REQUEST_DELAY,
                ),
                "France LiDAR HD MNH heights",
                tries=2,
            )
            q = _parse_geotiff_south_up(b, rows, cols)
            good = np.isfinite(q) & (q > 0) & (q < 250)
            if good.any():
                any_valid = True
            f, k = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
            out[f : f + rows, k : k + cols] = np.where(good, q, 0.0)
        if not any_valid:
            raise sources.NoData("LiDAR HD MNH heights are not available for this area")
        return out


PROVIDERS: dict[str, type[Provider]] = {
    "es": SpainProvider,
    "fr": FranceProvider,
}


def get_provider(code: str) -> Provider:
    key = code.strip().lower()
    if key not in PROVIDERS:
        raise sources.NoData(f"Unsupported country '{code}'. Supported: {', '.join(sorted(PROVIDERS))}")
    return PROVIDERS[key]()


def detect_provider(lonlat, country: str | None = None) -> Provider:
    """Select the active country provider from an optional override or the ride's WGS84 track."""
    if country:
        return get_provider(country)
    full_matches = [cls() for cls in PROVIDERS.values() if cls().contains_track(lonlat)]
    if full_matches:
        return full_matches[0]  # Spain is first for full backwards compatibility on border overlaps
    scored = [(cls().fraction_inside(lonlat), cls) for cls in PROVIDERS.values()]
    scored.sort(key=lambda pair: pair[0], reverse=True)
    if scored and scored[0][0] > 0.5:
        return scored[0][1]()
    raise sources.NoData("This area is not in a supported country (currently Spain and France)")
