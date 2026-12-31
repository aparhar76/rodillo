"""Country data providers for route generation.

Each provider supplies projected coordinate transforms (in meters), elevation, orthophotos,
optional LiDAR classification, buildings, doorways, heights, forest species and roadside edges.
Spain (EPSG:25830) preserves all existing behavior and cache keys unchanged.
France (EPSG:2154) uses IGN Géoplateforme (https://data.geopf.fr/, Licence Ouverte 2.0).
"""

from __future__ import annotations

import base64
import concurrent.futures
import hashlib
import html
import io
import json
import math
import os
import re
import secrets
from abc import ABC, abstractmethod
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlparse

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


PT_WMS_2025 = "https://cartografia.dgterritorio.gov.pt/wms/ortos2025"
PT_WMS_2018 = "https://cartografia.dgterritorio.gov.pt/wms/ortos2018"
PT_ORTHO_LAYER_2025 = "Ortos2025-RGB"
PT_ORTHO_LAYER_2018 = "Ortos2018-RGB"
PT_TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
PT_CDD_STAC_URL = "https://cdd.dgterritorio.gov.pt/eoapi/stac/search"
PT_CDD_OIDC_BASE = "https://auth.cdd.dgterritorio.gov.pt/realms/dgterritorio/protocol/openid-connect"
PT_CDD_AUTH_URL = f"{PT_CDD_OIDC_BASE}/auth"
PT_CDD_TOKEN_URL = f"{PT_CDD_OIDC_BASE}/token"
PT_CDD_CLIENT_ID = "aai-oidc-dgt"
PT_CDD_REDIRECT_URI = "https://cdd.dgterritorio.gov.pt/auth/callback"
PT_MDT_COLLECTION = "MDT-2m"
PT_MDS_COLLECTION = "MDS-2m"
PT_RELIEF_CELL = 4000
PT_FAR_ORTHO_STEP = 5.0  # stay well inside DGT Ortos2025's 1:50,000 scale threshold before downsampling to 10 m/px

# Simplified WGS84 boundary polygon for Mainland Portugal (lon, lat), tracing the Spain-Portugal border accurately.
PT_POLYGON_COORDS: list[tuple[float, float]] = [
    (-8.88, 41.87),  # Minho river mouth
    (-8.62, 42.03),
    (-8.19, 42.16),  # Melgaço
    (-7.52, 41.94),
    (-6.90, 41.96),
    (-6.54, 41.89),  # Bragança
    (-6.19, 41.50),  # Miranda do Douro
    (-6.52, 41.27),
    (-6.93, 41.02),  # Barca d'Alva
    (-6.83, 40.61),  # Vilar Formoso
    (-6.85, 40.28),  # Sabugal
    (-6.91, 39.82),  # Salvaterra do Extremo
    (-7.22, 39.63),
    (-7.26, 39.35),  # Marvão
    (-7.03, 39.03),  # Campo Maior
    (-7.17, 38.74),  # Elvas / Juromenha (west of Badajoz)
    (-7.10, 38.22),  # Mourão
    (-6.97, 38.13),  # Barrancos
    (-7.25, 37.90),
    (-7.42, 37.55),  # Mértola
    (-7.40, 37.18),  # Guadiana river mouth / VRSA
    (-7.92, 36.96),  # Faro / Algarve
    (-8.99, 36.96),  # Sagres
    (-8.90, 37.95),  # Sines
    (-9.20, 38.45),
    (-9.55, 38.78),  # Cabo da Roca
    (-9.42, 39.36),  # Peniche
    (-8.92, 40.15),  # Figueira da Foz
    (-8.73, 41.15),  # Porto
    (-8.88, 41.69),  # Viana do Castelo
    (-8.88, 41.87),
]


class Provider(ABC):
    """Base contract implemented by each supported country."""

    code: str
    name: str
    crs_epsg: int
    lon_bounds: tuple[float, float]
    lat_bounds: tuple[float, float]
    attribution: str
    polygon_coords: list[tuple[float, float]] | None = None

    def _polygon(self):
        if not self.polygon_coords:
            return None
        from shapely.geometry import Polygon

        return Polygon(self.polygon_coords)

    def contains_point(self, lon: float, lat: float) -> bool:
        if not (self.lon_bounds[0] <= lon <= self.lon_bounds[1] and self.lat_bounds[0] <= lat <= self.lat_bounds[1]):
            return False
        poly = self._polygon()
        if poly is None:
            return True
        from shapely.geometry import Point

        return bool(poly.covers(Point(lon, lat)))

    def contains_track(self, lonlat) -> bool:
        return self.fraction_inside(lonlat) >= 1.0

    def fraction_inside(self, lonlat) -> float:
        arr = np.asarray(lonlat, dtype=float)
        if not len(arr):
            return 0.0
        lon, lat = arr[:, 0], arr[:, 1]
        in_bbox = (
            (lon >= self.lon_bounds[0])
            & (lon <= self.lon_bounds[1])
            & (lat >= self.lat_bounds[0])
            & (lat <= self.lat_bounds[1])
        )
        poly = self._polygon()
        if poly is None or not in_bbox.any():
            return float(in_bbox.mean())
        import shapely

        inside = np.zeros(len(arr), dtype=bool)
        inside[in_bbox] = shapely.covers(poly, shapely.points(lon[in_bbox], lat[in_bbox]))
        return float(inside.mean())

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


_dgt_token_cache: dict[str, str] = {}


def decode_terrarium(rgb: np.ndarray) -> np.ndarray:
    """Decode AWS/Mapzen Terrarium RGB PNG pixels into elevation in meters."""
    arr = np.asarray(rgb, dtype="float32")
    return (arr[..., 0] * 256.0 + arr[..., 1] + arr[..., 2] / 256.0) - 32768.0


def _pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(48)).rstrip(b"=").decode("ascii")
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _dgt_parse_login_form(page_html: str, base_url: str) -> tuple[str, dict[str, str]]:
    form_match = re.search(r"<form\b[^>]*\baction=[\"']([^\"']+)[\"'][^>]*>(.*?)</form>", page_html, re.S | re.I)
    if not form_match:
        raise sources.NoData("DGT CDD login form not found in Keycloak auth response")
    action_url = urljoin(base_url, html.unescape(form_match.group(1)))
    hidden = {}
    for inp in re.finditer(r"<input\b[^>]*>", form_match.group(2), re.I):
        tag = inp.group(0)
        if not re.search(r"\btype=[\"']hidden[\"']", tag, re.I):
            continue
        name_m = re.search(r"\bname=[\"']([^\"']+)[\"']", tag, re.I)
        val_m = re.search(r"\bvalue=[\"']([^\"']*)[\"']", tag, re.I)
        if name_m:
            hidden[name_m.group(1)] = html.unescape(val_m.group(1)) if val_m else ""
    return action_url, hidden


def _dgt_get_token(force_refresh: bool = False) -> str:
    """Authenticate against DGT CDD Keycloak via OIDC Authorization Code + PKCE."""
    user = os.environ.get("DGT_USER", "").strip()
    password = os.environ.get("DGT_PASSWORD", "").strip()
    if not user or not password:
        raise sources.NoData("DGT CDD credentials not set (DGT_USER / DGT_PASSWORD)")
    if not force_refresh and "access_token" in _dgt_token_cache:
        return _dgt_token_cache["access_token"]

    session = sources._session()
    verifier, challenge = _pkce_pair()
    state = secrets.token_urlsafe(16)

    # 1. GET Keycloak authorization endpoint to obtain login form and session cookies.
    auth_resp = session.get(
        PT_CDD_AUTH_URL,
        params={
            "client_id": PT_CDD_CLIENT_ID,
            "redirect_uri": PT_CDD_REDIRECT_URI,
            "response_type": "code",
            "scope": "openid profile email",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        },
        timeout=(20, 60),
    )
    if auth_resp.status_code != 200:
        raise sources.NoData(f"DGT CDD auth page request failed (HTTP {auth_resp.status_code})")

    action_url, form_data = _dgt_parse_login_form(auth_resp.text, getattr(auth_resp, "url", PT_CDD_AUTH_URL))
    form_data["username"] = user
    form_data["password"] = password

    # 2. POST credentials without following the SPA callback redirect; extract authorization code.
    login_resp = session.post(action_url, data=form_data, allow_redirects=False, timeout=(20, 60))
    code = None
    next_url = None
    for _ in range(5):
        if login_resp.status_code not in (301, 302, 303, 307, 308):
            break
        location = login_resp.headers.get("Location") or login_resp.headers.get("location") or ""
        if not location:
            break
        next_url = urljoin(getattr(login_resp, "url", action_url), location)
        qs = parse_qs(urlparse(next_url).query)
        if "code" in qs and qs["code"]:
            code = qs["code"][0]
            break
        if "error" in qs:
            raise sources.NoData(f"DGT CDD login error: {qs['error'][0]}")
        login_resp = session.get(next_url, allow_redirects=False, timeout=(20, 60))

    if not code:
        status = login_resp.status_code
        raise sources.NoData(
            f"DGT CDD login did not return authorization code (HTTP {status}; check DGT_USER / DGT_PASSWORD)"
        )

    # 3. Exchange authorization code + PKCE verifier for bearer access token.
    token_resp = session.post(
        PT_CDD_TOKEN_URL,
        data={
            "grant_type": "authorization_code",
            "client_id": PT_CDD_CLIENT_ID,
            "code": code,
            "redirect_uri": PT_CDD_REDIRECT_URI,
            "code_verifier": verifier,
        },
        timeout=(20, 60),
    )
    if token_resp.status_code != 200:
        raise sources.NoData(f"DGT CDD token exchange failed (HTTP {token_resp.status_code})")
    token = json.loads(token_resp.content).get("access_token")
    if not token:
        raise sources.NoData("DGT CDD token response did not include access_token")
    _dgt_token_cache["access_token"] = token
    return token


def _fetch_dgt_stac_tiles(collection: str, bounds: sources.Box, crs_epsg: int, cache_dir: Path, progress=None) -> list[Path]:
    from pyproj import Transformer

    to_4326 = Transformer.from_crs(crs_epsg, 4326, always_xy=True)
    lons, lats = to_4326.transform([bounds.x0, bounds.x1, bounds.x0, bounds.x1], [bounds.y0, bounds.y0, bounds.y1, bounds.y1])
    bbox = [float(min(lons)), float(min(lats)), float(max(lons)), float(max(lats))]
    token = _dgt_get_token()
    session = sources._session()
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    r = session.post(PT_CDD_STAC_URL, json={"collections": [collection], "bbox": bbox, "limit": 100}, headers=headers, timeout=(20, 120))
    if r.status_code == 401:
        token = _dgt_get_token(force_refresh=True)
        headers["Authorization"] = f"Bearer {token}"
        r = session.post(PT_CDD_STAC_URL, json={"collections": [collection], "bbox": bbox, "limit": 100}, headers=headers, timeout=(20, 120))
    if r.status_code != 200:
        raise sources.NoData(f"DGT CDD STAC search failed for {collection} (HTTP {r.status_code})")
    features = json.loads(r.content).get("features") or []
    if not features:
        if progress:
            progress(f"DGT CDD STAC search returned 0 tiles for {collection} in bbox {[round(v, 4) for v in bbox]}")
        return []
    cache_dir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    for i, feat in enumerate(features):
        assets = feat.get("assets") or {}
        asset = next(
            (v for v in assets.values() if "tiff" in str(v.get("type", "")).lower() or str(v.get("href", "")).lower().endswith(".tif")),
            None,
        )
        if not asset or not asset.get("href"):
            continue
        fid = str(feat.get("id") or hashlib.sha1(asset["href"].encode()).hexdigest()[:12])
        dest = cache_dir / f"{collection}-{fid}.tif"
        if not dest.exists():
            resp = session.get(asset["href"], headers={"Authorization": f"Bearer {token}"}, timeout=(20, 180))
            if resp.status_code == 401:
                token = _dgt_get_token(force_refresh=True)
                resp = session.get(asset["href"], headers={"Authorization": f"Bearer {token}"}, timeout=(20, 180))
            if resp.status_code != 200 or resp.content[:2] not in (b"II", b"MM"):
                raise sources.NoData(f"DGT CDD download failed for {dest.name} (HTTP {resp.status_code})")
            tmp = dest.with_suffix(".part")
            tmp.write_bytes(resp.content)
            tmp.rename(dest)
        paths.append(dest)
        if progress:
            progress(f"DGT {collection}, tile {i + 1} of {len(features)}")
    return paths


def _mosaic_geotiffs_to_grid(tif_paths: list[Path], bounds: sources.Box, step: float) -> np.ndarray:
    """Mosaic georeferenced Float32 GeoTIFF tiles (south-up output) onto `bounds` at spacing `step`."""
    import tifffile

    rows = round(bounds.high / step) + 1
    cols = round(bounds.width / step) + 1
    out = np.full((rows, cols), np.nan, "float32")
    for path in tif_paths:
        with tifffile.TiffFile(path) as t:
            pag = t.pages[0]
            z = pag.asarray().astype("float32")
            if z.ndim == 3:
                z = z[..., 0]
            if "ModelPixelScaleTag" not in pag.tags or "ModelTiepointTag" not in pag.tags:
                continue
            px, py = pag.tags["ModelPixelScaleTag"].value[:2]
            _, _, _, ox, oy, _ = pag.tags["ModelTiepointTag"].value[:6]
        z = z[::-1]
        z = np.where(np.isfinite(z) & (z > -100.0), z, np.nan)
        south = oy - (z.shape[0] - 0.5) * py
        north = oy - 0.5 * py
        west = ox + 0.5 * px
        east = ox + (z.shape[1] - 0.5) * px
        if east < bounds.x0 or west > bounds.x1 or north < bounds.y0 or south > bounds.y1:
            continue
        r0 = max(0, math.floor((south - bounds.y0) / step))
        r1 = min(rows - 1, math.ceil((north - bounds.y0) / step))
        c0 = max(0, math.floor((west - bounds.x0) / step))
        c1 = min(cols - 1, math.ceil((east - bounds.x0) / step))
        if r1 < r0 or c1 < c0:
            continue
        gy = bounds.y0 + np.arange(r0, r1 + 1) * step
        gx = bounds.x0 + np.arange(c0, c1 + 1) * step
        iy = np.clip(np.round((gy - south) / py).astype(int), 0, z.shape[0] - 1)
        ix = np.clip(np.round((gx - west) / px).astype(int), 0, z.shape[1] - 1)
        patch = z[np.ix_(iy, ix)]
        dest = out[r0 : r1 + 1, c0 : c1 + 1]
        mask = np.isfinite(patch)
        dest[mask] = patch[mask]
    return out


def _fetch_terrarium_relief(bounds: sources.Box, step: float, progress=None, max_workers: int = 8) -> np.ndarray:
    """Zero-config keyless DEM fallback using AWS/Mapzen Terrarium XYZ tiles warped from EPSG:3857 to EPSG:3763."""
    from PIL import Image
    from pyproj import Transformer
    from scipy import ndimage as ndi

    to_3857 = Transformer.from_crs(3763, 3857, always_xy=True)
    to_4326 = Transformer.from_crs(3763, 4326, always_xy=True)
    _, mid_lat = to_4326.transform((bounds.x0 + bounds.x1) / 2, (bounds.y0 + bounds.y1) / 2)
    zoom = min(15, _choose_pm_zoom(step, float(mid_lat)))
    origin = 20037508.342789244
    tile_px = 256
    span = (2.0 * origin) / (2**zoom)
    px_res = span / tile_px

    def fetch_tile(rc: tuple[int, int]):
        r, col = rc
        url = PT_TERRARIUM_URL.format(z=zoom, x=col, y=r)
        b = sources._with_retries(
            lambda: sources._fetch_bytes(url, valid=lambda raw: raw[:4] == b"\x89PNG"),
            f"Terrarium tile z={zoom} r={r} c={col}",
            tries=4,
            log=progress,
        )
        return r, col, b

    out = np.full((round(bounds.high / step) + 1, round(bounds.width / step) + 1), np.nan, "float32")
    cells = list(bounds.grid_cells(PT_RELIEF_CELL))
    for i, c in enumerate(cells):
        rows = round(c.high / step) + 1
        cols = round(c.width / step) + 1
        cache_file = sources.CACHE / f"{sources._cache_key('pt-terrarium', [c.x0, c.y0, c.x1, c.y1, step, zoom], None)}.npy"
        if cache_file.exists():
            q = np.load(cache_file).astype("float32")
            if q.shape == (rows, cols):
                f, k = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
                out[f : f + rows, k : k + cols] = q
                if progress:
                    progress(f"Relief (Terrarium DEM), {i + 1} of {len(cells)} (cached)")
                continue

        xs = np.array([c.x0, c.x1, c.x0, c.x1])
        ys = np.array([c.y0, c.y0, c.y1, c.y1])
        mx, my = to_3857.transform(xs, ys)
        row_min, row_max, col_min, col_max = _mercator_tile_bounds(float(mx.min()), float(my.min()), float(mx.max()), float(my.max()), zoom)
        tiles = [(r, col) for r in range(row_min, row_max + 1) for col in range(col_min, col_max + 1)]
        canvas = np.zeros(((row_max - row_min + 1) * tile_px, (col_max - col_min + 1) * tile_px), "float32")
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
            for r, col, b in pool.map(fetch_tile, tiles):
                im = Image.open(io.BytesIO(b), formats=("PNG",)).convert("RGB")
                elev = decode_terrarium(np.asarray(im, dtype="float32"))
                rr, cc = (r - row_min) * tile_px, (col - col_min) * tile_px
                canvas[rr : rr + tile_px, cc : cc + tile_px] = elev

        gx = np.linspace(c.x0, c.x1, cols)
        gy = np.linspace(c.y0, c.y1, rows)  # south-up
        X, Y = np.meshgrid(gx, gy)
        MX, MY = to_3857.transform(X, Y)
        grid_x0 = -origin + col_min * span
        grid_y1 = origin - row_min * span
        src_col = np.clip((MX - grid_x0) / px_res - 0.5, 0, canvas.shape[1] - 1)
        src_row = np.clip((grid_y1 - MY) / px_res - 0.5, 0, canvas.shape[0] - 1)
        q = ndi.map_coordinates(canvas, [src_row, src_col], order=1, mode="nearest").astype("float32")
        sources.CACHE.mkdir(parents=True, exist_ok=True)
        tmp = cache_file.with_suffix(".part.npy")
        np.save(tmp, q)
        tmp.rename(cache_file)
        f, k = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
        out[f : f + rows, k : k + cols] = q
        if progress:
            progress(f"Relief (Terrarium DEM), {i + 1} of {len(cells)} ({len(tiles)} tiles)")
    return out


class PortugalProvider(Provider):
    """Mainland Portugal (EPSG:3763) using DGT orthophotos and DGT MDT-2m LiDAR with keyless Terrarium DEM fallback."""

    code = "pt"
    name = "Portugal"
    crs_epsg = 3763
    lon_bounds = (-9.6, -6.1)
    lat_bounds = (36.9, 42.2)
    polygon_coords = PT_POLYGON_COORDS
    attribution = "© OpenStreetMap contributors (ODbL) · © Direção-Geral do Território (DGT, CC BY 4.0) · Overture Maps Foundation"

    def __init__(self):
        self.used_fallback_dem = False

    def relief(self, bounds: sources.Box, step: float = 5.0, progress=None) -> np.ndarray:
        cache_dir = sources.CACHE / "pt_mdt"
        local_tifs = sorted(cache_dir.glob("*.tif")) if cache_dir.is_dir() else []
        has_creds = bool(os.environ.get("DGT_USER", "").strip() and os.environ.get("DGT_PASSWORD", "").strip())

        if local_tifs or has_creds:
            try:
                tif_paths = list(local_tifs)
                if has_creds:
                    fetched = _fetch_dgt_stac_tiles(PT_MDT_COLLECTION, bounds, self.crs_epsg, cache_dir, progress=progress)
                    tif_paths = sorted(set(tif_paths + fetched))
                if tif_paths:
                    z = _mosaic_geotiffs_to_grid(tif_paths, bounds, step)
                    if np.isfinite(z).mean() >= 0.8:
                        return sources.fill_holes(z, x0=bounds.x0, y0=bounds.y0, step=step)
                    if progress:
                        progress("DGT MDT-2m cache does not fully cover this route; falling back to Terrarium DEM...")
            except Exception as e:
                if progress:
                    progress(f"DGT MDT-2m unavailable ({sources._error_summary(e)}); falling back to Terrarium DEM...")

        self.used_fallback_dem = True
        if "Elevation Tiles (AWS/Mapzen)" not in self.attribution:
            self.attribution += " · Elevation Tiles (AWS/Mapzen)"
        if progress:
            progress(
                "Using keyless Terrarium DEM fallback (set DGT_USER and DGT_PASSWORD from cdd.dgterritorio.gov.pt for 2 m DGT LiDAR)."
            )
        z = _fetch_terrarium_relief(bounds, step, progress=progress)
        return sources.fill_holes(z, x0=bounds.x0, y0=bounds.y0, step=step)

    def orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray:
        return sources._fetch_map(
            PT_WMS_2025, PT_ORTHO_LAYER_2025, bounds, 1, "image/jpeg", "the orthophoto", progress=progress, crs=f"EPSG:{self.crs_epsg}"
        )

    def far_orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray:
        from PIL import Image

        # Ortos2025 enforces a 1:50,000 scale limit: fetch 4 km cells at 5 m/px (well within scale) and downsample to 10 m/px.
        out = np.zeros((round(bounds.high / 10), round(bounds.width / 10), 3), "uint8")
        cells = list(bounds.grid_cells(sources.PHOTO_CELL))
        for i, c in enumerate(cells):
            im_hi, cached = sources._fetch_wms_cell(
                PT_WMS_2025, PT_ORTHO_LAYER_2025, c, PT_FAR_ORTHO_STEP, "image/jpeg", "the orthophoto", progress=progress, crs=f"EPSG:{self.crs_epsg}"
            )
            if float(im_hi.std()) < 1.5:
                im_hi, cached = sources._fetch_wms_cell(
                    PT_WMS_2018, PT_ORTHO_LAYER_2018, c, PT_FAR_ORTHO_STEP, "image/jpeg", "the orthophoto", progress=progress, crs=f"EPSG:{self.crs_epsg}"
                )
            tw, th = round(c.width / 10), round(c.high / 10)
            im_lo = np.asarray(Image.fromarray(im_hi[::-1]).resize((tw, th), Image.Resampling.BILINEAR), dtype="uint8")[::-1]
            f, k = round((c.y0 - bounds.y0) / 10), round((c.x0 - bounds.x0) / 10)
            out[f : f + th, k : k + tw] = im_lo
            if progress:
                progress(f"Far orthophoto (DGT), cell {i + 1} of {len(cells)}" + (" (cached)" if cached else ""))
        return out

    def house_heights(self, bounds: sources.Box, step: float = 2.5, kind: str = "buildings") -> np.ndarray:
        if not (os.environ.get("DGT_USER", "").strip() and os.environ.get("DGT_PASSWORD", "").strip()):
            raise sources.NoData("DGT CDD credentials not set (DGT_USER / DGT_PASSWORD)")
        mdt_dir = sources.CACHE / "pt_mdt"
        mds_dir = sources.CACHE / "pt_mds"
        mdt_paths = _fetch_dgt_stac_tiles(PT_MDT_COLLECTION, bounds, self.crs_epsg, mdt_dir)
        mds_paths = _fetch_dgt_stac_tiles(PT_MDS_COLLECTION, bounds, self.crs_epsg, mds_dir)
        if not mdt_paths or not mds_paths:
            raise sources.NoData("DGT CDD MDS-2m / MDT-2m tiles are not available for this area")
        mdt = _mosaic_geotiffs_to_grid(mdt_paths, bounds, step)
        mds = _mosaic_geotiffs_to_grid(mds_paths, bounds, step)
        diff = np.maximum(0.0, mds - mdt)
        valid = np.isfinite(diff) & (diff < 250.0)
        if not valid.any():
            raise sources.NoData("DGT CDD MDS-2m / MDT-2m height model is empty for this area")
        out = np.where(valid, diff, 0.0).astype("float32")
        return out[: round(bounds.high / step), : round(bounds.width / step)]


PROVIDERS: dict[str, type[Provider]] = {
    "pt": PortugalProvider,
    "es": SpainProvider,
    "fr": FranceProvider,
}


def get_provider(code: str) -> Provider:
    key = code.strip().lower()
    if key not in PROVIDERS:
        raise sources.NoData(f"Unsupported country '{code}'. Supported: {', '.join(sorted(PROVIDERS))}")
    return PROVIDERS[key]()


def _provider_area(provider: Provider) -> float:
    poly = provider._polygon()
    if poly is not None:
        return float(poly.area)
    return (provider.lon_bounds[1] - provider.lon_bounds[0]) * (provider.lat_bounds[1] - provider.lat_bounds[0])


def detect_provider(lonlat, country: str | None = None) -> Provider:
    """Select the active country provider from an optional override or the ride's WGS84 track."""
    if country:
        return get_provider(country)
    scored = [(cls().fraction_inside(lonlat), _provider_area(cls()), cls) for cls in PROVIDERS.values()]
    # Highest fraction wins; on ties (e.g., Portugal inside Spain's bbox), prefer the smaller/more specific boundary.
    scored.sort(key=lambda t: (-t[0], t[1]))
    if scored and scored[0][0] > 0.5:
        return scored[0][2]()
    raise sources.NoData("This area is not in a supported country (currently Spain, France and Portugal)")
