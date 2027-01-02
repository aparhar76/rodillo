"""Country data providers for route generation.

Each provider supplies projected coordinate transforms (in meters), elevation, orthophotos,
optional LiDAR classification, buildings, doorways, heights, forest species and roadside edges.
Spain (EPSG:25830) preserves all existing behavior and cache keys unchanged.
France (EPSG:2154) uses IGN Géoplateforme (https://data.geopf.fr/, Licence Ouverte 2.0).
"""

from __future__ import annotations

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
from urllib.parse import urljoin, urlparse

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
PT_CDD_STAC_URL = "https://cdd.dgterritorio.gov.pt/dgt-be/v1/search"
PT_CDD_OIDC_BASE = "https://auth.cdd.dgterritorio.gov.pt/realms/dgterritorio/protocol/openid-connect"
PT_CDD_AUTH_URL = f"{PT_CDD_OIDC_BASE}/auth"
PT_CDD_CLIENT_ID = "aai-oidc-dgt"
PT_CDD_REDIRECT_URI = "https://cdd.dgterritorio.gov.pt/auth/callback"
PT_MDT_COLLECTION = "MDT-2m"
PT_MDS_COLLECTION = "MDS-2m"
PT_RELIEF_CELL = 4000
PT_FAR_ORTHO_STEP = 5.0  # stay well inside DGT Ortos2025's 1:50,000 scale threshold before downsampling to 10 m/px

CH_WMTS_BASE = "https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056"
CH_WMTS_CAPS = "https://wmts.geo.admin.ch/EPSG/2056/1.0.0/WMTSCapabilities.xml"
CH_WMS = "https://wms.geo.admin.ch/"
CH_ORTHO_LAYER = "ch.swisstopo.swissimage"
CH_STAC_BASE = "https://data.geo.admin.ch/api/stac/v1/collections"
CH_ALTI3D_COLLECTION = "ch.swisstopo.swissalti3d"
CH_SURFACE3D_COLLECTION = "ch.swisstopo.swisssurface3d-raster"
CH_RELIEF_CELL = 4000

JP_PHOTO_URL = "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg"
JP_DEM5A_URL = "https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/{z}/{x}/{y}.png"
JP_DEM5B_URL = "https://cyberjapandata.gsi.go.jp/xyz/dem5b_png/{z}/{x}/{y}.png"
JP_DEM10_URL = "https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png"
JP_RELIEF_CELL = 4000
JP_MAX_WORKERS = 6

# Simplified WGS84 boundary polygon for Switzerland + Liechtenstein (lon, lat),
# separating Geneva / Jura / Valais cleanly from France (Chamonix, Annecy, Alsace).
CH_POLYGON_COORDS: list[tuple[float, float]] = [
    (5.95, 46.13),  # SW Geneva
    (6.10, 46.46),  # Jura / Nyon
    (6.48, 46.90),  # Neuchâtel Jura
    (6.85, 47.42),  # Porrentruy / Ajoie
    (7.59, 47.59),  # Basel
    (8.58, 47.81),  # Schaffhausen
    (9.56, 47.52),  # Lake Constance
    (9.63, 47.27),  # Liechtenstein N
    (9.62, 47.05),  # Liechtenstein S
    (10.49, 46.85),  # Engadin / Samnaun
    (10.49, 46.54),  # Val Müstair
    (10.14, 46.17),  # Poschiavo
    (9.42, 46.25),  # Bregaglia
    (9.03, 45.82),  # Chiasso (Ticino S)
    (8.38, 46.46),  # Nufenen / Valais
    (7.65, 45.92),  # Zermatt / Matterhorn
    (7.17, 45.87),  # Grand St. Bernard
    (6.98, 46.02),  # NE of Chamonix
    (6.80, 46.40),  # Lake Geneva S
    (6.25, 46.13),  # S Geneva
    (5.95, 46.13),
]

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

    def bind_track(self, lonlat) -> "Provider":
        """Optionally bind track-dependent state (e.g., dynamic UTM zone). Static-CRS providers return self unchanged."""
        return self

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

    def bind_track(self, lonlat) -> "Provider":
        """Optionally bind track-dependent state (e.g., dynamic UTM zone). Static-CRS providers return self unchanged."""
        return self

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


_dgt_session_cache: dict[str, object] = {}


def decode_terrarium(rgb: np.ndarray) -> np.ndarray:
    """Decode AWS/Mapzen Terrarium RGB PNG pixels into elevation in meters."""
    arr = np.asarray(rgb, dtype="float32")
    return (arr[..., 0] * 256.0 + arr[..., 1] + arr[..., 2] / 256.0) - 32768.0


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


def _dgt_has_auth_cookie(session) -> bool:
    cookies = getattr(session, "cookies", None)
    if cookies is None:
        return False
    names = {c.name for c in cookies} if hasattr(cookies, "__iter__") and not isinstance(cookies, dict) else set(cookies.keys())
    return bool(names & {"auth_session", "connect.sid"})


def _dgt_session(force_refresh: bool = False):
    """Authenticate against DGT CDD via Keycloak and retain session cookies (aai-oidc-dgt is confidential)."""
    user = os.environ.get("DGT_USER", "").strip()
    password = os.environ.get("DGT_PASSWORD", "").strip()
    if not user or not password:
        raise sources.NoData("DGT CDD credentials not set (DGT_USER / DGT_PASSWORD)")
    if not force_refresh and "session" in _dgt_session_cache:
        return _dgt_session_cache["session"]

    import requests

    session = requests.Session()
    session.headers.update({"User-Agent": sources.USER_AGENT})
    state = secrets.token_urlsafe(16)

    # 1. GET Keycloak authorization endpoint to obtain login form and cookies.
    auth_resp = session.get(
        PT_CDD_AUTH_URL,
        params={
            "client_id": PT_CDD_CLIENT_ID,
            "redirect_uri": PT_CDD_REDIRECT_URI,
            "response_type": "code",
            "scope": "openid profile email",
            "state": state,
        },
        timeout=(20, 60),
    )
    if auth_resp.status_code != 200:
        raise sources.NoData(f"DGT CDD auth page request failed (HTTP {auth_resp.status_code})")

    action_url, form_data = _dgt_parse_login_form(auth_resp.text, getattr(auth_resp, "url", PT_CDD_AUTH_URL))
    form_data["username"] = user
    form_data["password"] = password

    # 2. POST credentials and follow redirects through /auth/callback so DGT sets session cookies.
    login_resp = session.post(action_url, data=form_data, allow_redirects=True, timeout=(20, 60))
    final_host = urlparse(getattr(login_resp, "url", "")).hostname or ""
    if final_host != "cdd.dgterritorio.gov.pt" or not _dgt_has_auth_cookie(session):
        raise sources.NoData(
            f"DGT CDD login did not establish session cookies (HTTP {login_resp.status_code}, host={final_host!r}; check DGT_USER / DGT_PASSWORD)"
        )

    _dgt_session_cache["session"] = session
    return session


def _select_dgt_asset(assets: dict) -> dict | None:
    if not assets:
        return None
    for key in ("Data", "data"):
        if key in assets and assets[key].get("href"):
            return assets[key]
    for v in assets.values():
        if v.get("href") and "tiff" in str(v.get("type", "")).lower():
            return v
    return next((v for v in assets.values() if v.get("href")), None)


def _fetch_dgt_stac_tiles(collection: str, bounds: sources.Box, crs_epsg: int, cache_dir: Path, progress=None) -> list[Path]:
    from pyproj import Transformer

    to_4326 = Transformer.from_crs(crs_epsg, 4326, always_xy=True)
    lons, lats = to_4326.transform([bounds.x0, bounds.x1, bounds.x0, bounds.x1], [bounds.y0, bounds.y0, bounds.y1, bounds.y1])
    bbox = [float(min(lons)), float(min(lats)), float(max(lons)), float(max(lats))]
    session = _dgt_session()
    headers = {"Content-Type": "application/json"}

    # Search STAC and follow pagination links (rel == "next").
    features: list[dict] = []
    next_url: str | None = PT_CDD_STAC_URL
    next_method = "POST"
    next_body: dict | None = {"collections": [collection], "bbox": bbox, "limit": 100}
    seen_pages: set[tuple[str, str, str]] = set()
    for _ in range(50):
        if not next_url:
            break
        page_key = (next_method, next_url, json.dumps(next_body, sort_keys=True) if next_body is not None else "")
        if page_key in seen_pages:
            break
        seen_pages.add(page_key)
        if next_method == "POST":
            r = session.post(next_url, json=next_body, headers=headers, timeout=(20, 120))
        else:
            r = session.get(next_url, timeout=(20, 120))
        if r.status_code in (401, 403):
            session = _dgt_session(force_refresh=True)
            if next_method == "POST":
                r = session.post(next_url, json=next_body, headers=headers, timeout=(20, 120))
            else:
                r = session.get(next_url, timeout=(20, 120))
        if r.status_code != 200:
            raise sources.NoData(f"DGT CDD STAC search failed for {collection} (HTTP {r.status_code})")
        payload = json.loads(r.content)
        features.extend(payload.get("features") or [])

        next_link = next((lnk for lnk in (payload.get("links") or []) if lnk.get("rel") == "next" and lnk.get("href")), None)
        if not next_link:
            break
        next_url = next_link["href"]
        next_method = str(next_link.get("method") or "GET").upper()
        next_body = next_link.get("body") if next_method == "POST" else None

    if not features:
        if progress:
            progress(f"DGT CDD STAC search returned 0 tiles for {collection} in bbox {[round(v, 4) for v in bbox]}")
        return []

    cache_dir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    for i, feat in enumerate(features):
        asset = _select_dgt_asset(feat.get("assets") or {})
        if not asset or not asset.get("href"):
            continue
        fid = str(feat.get("id") or hashlib.sha1(asset["href"].encode()).hexdigest()[:12])
        dest = cache_dir / f"{collection}-{fid}.tif"
        if not dest.exists():
            resp = session.get(asset["href"], timeout=(20, 180))
            if resp.status_code in (401, 403) or resp.content[:2] not in (b"II", b"MM"):
                session = _dgt_session(force_refresh=True)
                resp = session.get(asset["href"], timeout=(20, 180))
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


def _fetch_terrarium_relief(
    bounds: sources.Box, step: float, progress=None, max_workers: int = 8, crs_epsg: int = 3763
) -> np.ndarray:
    """Zero-config keyless DEM fallback using AWS/Mapzen Terrarium XYZ tiles warped from EPSG:3857 to `crs_epsg`."""
    from PIL import Image
    from pyproj import Transformer
    from scipy import ndimage as ndi

    to_3857 = Transformer.from_crs(crs_epsg, 3857, always_xy=True)
    to_4326 = Transformer.from_crs(crs_epsg, 4326, always_xy=True)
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
        cache_key_name = "pt-terrarium" if crs_epsg == 3763 else f"terrarium-{crs_epsg}"
        cache_file = sources.CACHE / f"{sources._cache_key(cache_key_name, [c.x0, c.y0, c.x1, c.y1, step, zoom], None)}.npy"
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


def _select_swisstopo_cog_asset(assets: dict, prefer_gsd: float = 2.0) -> dict | None:
    """Select the 2 m COG asset from a swisstopo STAC item (skipping 0.5 m COGs to avoid ~26 MB/tile downloads)."""
    if not assets:
        return None
    for key, asset in assets.items():
        href = str(asset.get("href") or "")
        if not href:
            continue
        gsd = asset.get("eo:gsd")
        low_key = key.lower()
        low_href = href.lower()
        if gsd == prefer_gsd or f"_{int(prefer_gsd)}_2056_" in low_href or f"_{int(prefer_gsd)}_2056_" in low_key:
            return asset
    return None


def _fetch_swisstopo_stac_tiles(collection: str, bounds: sources.Box, cache_dir: Path, progress=None) -> list[Path]:
    """Query the keyless swisstopo STAC API and cache 2 m EPSG:2056 GeoTIFF tiles locally."""
    from pyproj import Transformer

    to_4326 = Transformer.from_crs(2056, 4326, always_xy=True)
    lons, lats = to_4326.transform([bounds.x0, bounds.x1, bounds.x0, bounds.x1], [bounds.y0, bounds.y0, bounds.y1, bounds.y1])
    bbox_str = f"{min(lons):.6f},{min(lats):.6f},{max(lons):.6f},{max(lats):.6f}"
    session = sources._session()

    features: list[dict] = []
    next_url: str | None = f"{CH_STAC_BASE}/{collection}/items?bbox={bbox_str}&limit=100"
    seen_urls: set[str] = set()
    for _ in range(50):
        if not next_url or next_url in seen_urls:
            break
        seen_urls.add(next_url)
        r = session.get(next_url, timeout=(20, 120))
        if r.status_code != 200:
            raise sources.NoData(f"swisstopo STAC request failed for {collection} (HTTP {r.status_code})")
        payload = json.loads(r.content)
        features.extend(payload.get("features") or [])
        next_link = next((lnk for lnk in (payload.get("links") or []) if lnk.get("rel") == "next" and lnk.get("href")), None)
        next_url = next_link["href"] if next_link else None

    if not features:
        return []

    cache_dir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    for i, feat in enumerate(features):
        asset = _select_swisstopo_cog_asset(feat.get("assets") or {}, prefer_gsd=2.0)
        if not asset or not asset.get("href"):
            continue
        href = asset["href"]
        fid = str(feat.get("id") or hashlib.sha1(href.encode()).hexdigest()[:12])
        dest = cache_dir / f"{collection}-{fid}-2m.tif"
        if not dest.exists():
            b = sources._with_retries(
                lambda: sources._fetch_bytes(href, valid=lambda raw: raw[:2] in (b"II", b"MM")),
                f"swisstopo {collection} tile {i + 1}/{len(features)}",
                tries=4,
                log=progress,
            )
            tmp = dest.with_suffix(".part")
            tmp.write_bytes(b)
            tmp.rename(dest)
        paths.append(dest)
        if progress:
            progress(f"swisstopo {collection}, tile {i + 1} of {len(features)}")
    return paths


def _ch_ortho_cell_cache_file(c: sources.Box, meters: float) -> Path:
    an, al = round(c.width / meters), round(c.high / meters)
    p = dict(
        SERVICE="WMS",
        VERSION="1.3.0",
        REQUEST="GetMap",
        LAYERS=CH_ORTHO_LAYER,
        STYLES="",
        CRS="EPSG:2056",
        BBOX=f"{c.x0:.1f},{c.y0:.1f},{c.x1:.1f},{c.y1:.1f}",
        WIDTH=an,
        HEIGHT=al,
        FORMAT="image/jpeg",
    )
    return sources.CACHE / f"{sources._cache_key(CH_WMS, p, None)}.img"


def _fetch_ch_wmts_orthophoto(bounds: sources.Box, meters: float, progress=None, max_workers: int = 8) -> np.ndarray:
    """Fetch keyless swisstopo SWISSIMAGE WMTS tiles (EPSG:2056, Time=current) and cache stitched 4 km cells."""
    from PIL import Image

    cap_xml, _ = sources._with_retries(
        lambda: sources._download_cached(CH_WMTS_CAPS, extension="xml", delay=0.0),
        "the swisstopo WMTS capabilities",
        tries=3,
        log=progress,
    )
    matrix = sources._select_wmts_matrix(sources._parse_wmts_matrix_set(cap_xml, "2056"), meters)
    tw, th, res = matrix["tile_w"], matrix["tile_h"], matrix["res"]
    ox, oy = matrix["origin_x"], matrix["origin_y"]
    span_x, span_y = tw * res, th * res

    cells = list(bounds.grid_cells(sources.PHOTO_CELL * meters if meters > 2 else sources.PHOTO_CELL))
    if progress:
        progress(f"Orthophoto (swisstopo WMTS): matrix {matrix['id']} ({res:.2f} m/px), {len(cells)} cells")

    def good_tile(b, size=(tw, th)):
        im = Image.open(io.BytesIO(b), formats=("JPEG", "PNG"))
        if im.size != size:
            return False
        im.load()
        return True

    def fetch_one(rc: tuple[int, int]):
        r, col = rc
        # Always include Time=current (`default/current/2056/...`) and {col}/{row} order.
        url = f"{CH_WMTS_BASE}/{matrix['id']}/{col}/{r}.jpeg"
        b = sources._with_retries(
            lambda: sources._fetch_bytes(url, valid=good_tile),
            f"SWISSIMAGE tile z={matrix['id']} c={col} r={r}",
            tries=4,
            log=progress,
        )
        return r, col, b

    out = np.zeros((round(bounds.high / meters), round(bounds.width / meters), 3), "uint8")
    for i, c in enumerate(cells):
        an, al = round(c.width / meters), round(c.high / meters)
        cache_file = _ch_ortho_cell_cache_file(c, meters)
        if cache_file.exists():
            im = Image.open(io.BytesIO(cache_file.read_bytes()), formats=("JPEG", "PNG")).convert("RGB")
            if im.size == (an, al):
                f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
                out[f : f + al, k : k + an] = np.asarray(im, dtype="uint8")[::-1]
                if progress:
                    progress(f"Orthophoto (swisstopo WMTS), cell {i + 1} of {len(cells)} (cached)")
                continue

        row_min, row_max, col_min, col_max = sources._wmts_tile_range(c, matrix)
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
        sources.CACHE.mkdir(parents=True, exist_ok=True)
        tmp = cache_file.with_suffix(".part")
        tmp.write_bytes(buf.getvalue())
        tmp.rename(cache_file)

        f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
        out[f : f + al, k : k + an] = np.asarray(cell_im, dtype="uint8")[::-1]
        if progress:
            progress(f"Orthophoto (swisstopo WMTS), cell {i + 1} of {len(cells)} ({len(tiles)} tiles)")

    return out


class SwitzerlandProvider(Provider):
    """Switzerland & Liechtenstein (EPSG:2056) using keyless swisstopo OGD services."""

    code = "ch"
    name = "Switzerland"
    crs_epsg = 2056
    lon_bounds = (5.95, 10.50)
    lat_bounds = (45.80, 47.82)
    polygon_coords = CH_POLYGON_COORDS
    attribution = "© OpenStreetMap contributors (ODbL) · © swisstopo (OGD) · Overture Maps Foundation"

    def __init__(self):
        self.used_fallback_dem = False

    def relief(self, bounds: sources.Box, step: float = 5.0, progress=None) -> np.ndarray:
        cache_dir = sources.CACHE / "ch_alti3d"
        z = np.full((round(bounds.high / step) + 1, round(bounds.width / step) + 1), np.nan, "float32")
        try:
            tif_paths = _fetch_swisstopo_stac_tiles(CH_ALTI3D_COLLECTION, bounds, cache_dir, progress=progress)
            if tif_paths:
                z = _mosaic_geotiffs_to_grid(tif_paths, bounds, step)
        except Exception as e:
            if progress:
                progress(f"swissALTI3D unavailable ({sources._error_summary(e)}); falling back to Terrarium DEM...")

        if not np.isfinite(z).all():
            self.used_fallback_dem = True
            if "Elevation Tiles (AWS/Mapzen)" not in self.attribution:
                self.attribution += " · Elevation Tiles (AWS/Mapzen)"
            if progress:
                progress("Filling cross-border or missing swissALTI3D pixels with keyless Terrarium DEM fallback...")
            fb = _fetch_terrarium_relief(bounds, step, progress=progress, crs_epsg=self.crs_epsg)
            z = np.where(np.isfinite(z), z, fb)
        return sources.fill_holes(z, x0=bounds.x0, y0=bounds.y0, step=step)

    def orthophoto(self, bounds: sources.Box, progress=None, use_wmts: bool = True) -> np.ndarray:
        if use_wmts:
            try:
                return _fetch_ch_wmts_orthophoto(bounds, 1, progress=progress)
            except Exception as e:
                if progress:
                    progress(f"swisstopo WMTS unavailable ({sources._error_summary(e)}), falling back to WMS...")
        return sources._fetch_map(
            CH_WMS, CH_ORTHO_LAYER, bounds, 1, "image/jpeg", "the orthophoto", progress=progress, crs=f"EPSG:{self.crs_epsg}"
        )

    def far_orthophoto(self, bounds: sources.Box, progress=None, use_wmts: bool = True) -> np.ndarray:
        if use_wmts:
            try:
                return _fetch_ch_wmts_orthophoto(bounds, 10, progress=progress)
            except Exception as e:
                if progress:
                    progress(f"swisstopo WMTS unavailable ({sources._error_summary(e)}), falling back to WMS...")
        return sources._fetch_map(
            CH_WMS, CH_ORTHO_LAYER, bounds, 10, "image/jpeg", "the orthophoto", progress=progress, crs=f"EPSG:{self.crs_epsg}"
        )

    def house_heights(self, bounds: sources.Box, step: float = 2.5, kind: str = "buildings") -> np.ndarray:
        try:
            dtm_paths = _fetch_swisstopo_stac_tiles(CH_ALTI3D_COLLECTION, bounds, sources.CACHE / "ch_alti3d")
            dsm_paths = _fetch_swisstopo_stac_tiles(CH_SURFACE3D_COLLECTION, bounds, sources.CACHE / "ch_surface3d")
        except Exception as e:
            raise sources.NoData(f"swissSURFACE3D Raster unavailable ({sources._error_summary(e)})") from e
        if not dtm_paths or not dsm_paths:
            raise sources.NoData("swissSURFACE3D Raster 2 m heights are not available for this area")
        dtm = _mosaic_geotiffs_to_grid(dtm_paths, bounds, step)
        dsm = _mosaic_geotiffs_to_grid(dsm_paths, bounds, step)
        diff = np.maximum(0.0, dsm - dtm)
        valid = np.isfinite(diff) & (diff < 250.0)
        if not valid.any():
            raise sources.NoData("swissSURFACE3D Raster height model is empty for this area")
        out = np.where(valid, diff, 0.0).astype("float32")
        return out[: round(bounds.high / step), : round(bounds.width / step)]


def decode_gsi_png(rgb: np.ndarray) -> np.ndarray:
    """Decode GSI 24-bit RGB PNG elevation tiles (0.01 m units; (128, 0, 0) => NaN)."""
    arr = np.asarray(rgb, dtype="int32")
    x = (arr[..., 0] << 16) + (arr[..., 1] << 8) + arr[..., 2]
    out = np.where(x < (1 << 23), x * 0.01, (x - (1 << 24)) * 0.01).astype("float32")
    out[x == (1 << 23)] = np.nan
    return out


def _fetch_gsi_dem_cell_layer(
    url_template: str, zoom: int, c: sources.Box, rows: int, cols: int, crs_epsg: int, progress=None
) -> np.ndarray:
    """Fetch a single GSI DEM PNG tier for one cell, treating HTTP 404 as immediate fallthrough (no retry)."""
    from PIL import Image
    from pyproj import Transformer
    from scipy import ndimage as ndi

    to_3857 = Transformer.from_crs(crs_epsg, 3857, always_xy=True)
    origin = 20037508.342789244
    tile_px = 256
    span = (2.0 * origin) / (2**zoom)
    px_res = span / tile_px

    xs = np.array([c.x0, c.x1, c.x0, c.x1])
    ys = np.array([c.y0, c.y0, c.y1, c.y1])
    mx, my = to_3857.transform(xs, ys)
    row_min, row_max, col_min, col_max = _mercator_tile_bounds(float(mx.min()), float(my.min()), float(mx.max()), float(my.max()), zoom)
    tiles = [(r, col) for r in range(row_min, row_max + 1) for col in range(col_min, col_max + 1)]

    def fetch_tile(rc: tuple[int, int]):
        r, col = rc
        url = url_template.format(z=zoom, x=col, y=r)
        try:
            b = sources._with_retries(
                lambda: sources._fetch_bytes(url, valid=lambda raw: raw[:4] == b"\x89PNG"),
                f"GSI DEM tile z={zoom} x={col} y={r}",
                tries=3,
                log=progress,
            )
            return r, col, b
        except sources.NoData as e:
            if "HTTP 404" in str(e):
                return r, col, None
            raise

    canvas = np.full(((row_max - row_min + 1) * tile_px, (col_max - col_min + 1) * tile_px), np.nan, "float32")
    got_any = False
    with concurrent.futures.ThreadPoolExecutor(max_workers=JP_MAX_WORKERS) as pool:
        for r, col, b in pool.map(fetch_tile, tiles):
            if b is None:
                continue
            im = Image.open(io.BytesIO(b), formats=("PNG",)).convert("RGB")
            elev = decode_gsi_png(np.asarray(im, dtype="uint8"))
            rr, cc = (r - row_min) * tile_px, (col - col_min) * tile_px
            canvas[rr : rr + tile_px, cc : cc + tile_px] = elev
            got_any = True
    if not got_any:
        return np.full((rows, cols), np.nan, "float32")

    gx = np.linspace(c.x0, c.x1, cols)
    gy = np.linspace(c.y0, c.y1, rows)  # south-up
    X, Y = np.meshgrid(gx, gy)
    MX, MY = to_3857.transform(X, Y)
    grid_x0 = -origin + col_min * span
    grid_y1 = origin - row_min * span
    src_col = np.clip((MX - grid_x0) / px_res - 0.5, 0, canvas.shape[1] - 1)
    src_row = np.clip((grid_y1 - MY) / px_res - 0.5, 0, canvas.shape[0] - 1)
    # Bilinear where valid; preserve NaN holes cleanly via nearest-neighbor check.
    lin = ndi.map_coordinates(np.nan_to_num(canvas, nan=0.0), [src_row, src_col], order=1, mode="nearest").astype("float32")
    nn_valid = ndi.map_coordinates(np.isfinite(canvas).astype("float32"), [src_row, src_col], order=0, mode="nearest") > 0.5
    return np.where(nn_valid, lin, np.nan).astype("float32")


def _fetch_jp_ortho(bounds: sources.Box, meters: float, crs_epsg: int, progress=None) -> np.ndarray:
    """Fetch keyless GSI seamlessphoto XYZ tiles, warp to `crs_epsg`, and cache stitched 4 km cells."""
    from PIL import Image
    from pyproj import Transformer
    from scipy import ndimage as ndi

    zoom = 17 if meters <= 2 else 14
    origin = 20037508.342789244
    tile_px = 256
    span = (2.0 * origin) / (2**zoom)
    px_res = span / tile_px
    to_3857 = Transformer.from_crs(crs_epsg, 3857, always_xy=True)

    cells = list(bounds.grid_cells(sources.PHOTO_CELL * meters if meters > 2 else sources.PHOTO_CELL))
    if progress:
        progress(f"Orthophoto (GSI seamlessphoto): z={zoom}, {len(cells)} cells (EPSG:{crs_epsg})")

    def good_tile(b):
        im = Image.open(io.BytesIO(b), formats=("JPEG", "PNG"))
        if im.size != (tile_px, tile_px):
            return False
        im.load()
        return True

    def fetch_tile(rc: tuple[int, int]):
        r, col = rc
        url = JP_PHOTO_URL.format(z=zoom, x=col, y=r)
        b = sources._with_retries(
            lambda: sources._fetch_bytes(url, valid=good_tile),
            f"GSI photo tile z={zoom} x={col} y={r}",
            tries=4,
            log=progress,
        )
        return r, col, b

    out = np.zeros((round(bounds.high / meters), round(bounds.width / meters), 3), "uint8")
    for i, c in enumerate(cells):
        an, al = round(c.width / meters), round(c.high / meters)
        cache_file = sources.CACHE / f"{sources._cache_key('jp-ortho', [c.x0, c.y0, c.x1, c.y1, meters, zoom, crs_epsg], None)}.img"
        if cache_file.exists():
            im = Image.open(io.BytesIO(cache_file.read_bytes()), formats=("JPEG", "PNG")).convert("RGB")
            if im.size == (an, al):
                f, k = round((c.y0 - bounds.y0) / meters), round((c.x0 - bounds.x0) / meters)
                out[f : f + al, k : k + an] = np.asarray(im, dtype="uint8")[::-1]
                if progress:
                    progress(f"Orthophoto (GSI), cell {i + 1} of {len(cells)} (cached)")
                continue

        xs = np.array([c.x0, c.x1, c.x0, c.x1])
        ys = np.array([c.y0, c.y0, c.y1, c.y1])
        mx, my = to_3857.transform(xs, ys)
        row_min, row_max, col_min, col_max = _mercator_tile_bounds(float(mx.min()), float(my.min()), float(mx.max()), float(my.max()), zoom)
        tiles = [(r, col) for r in range(row_min, row_max + 1) for col in range(col_min, col_max + 1)]
        canvas = Image.new("RGB", ((col_max - col_min + 1) * tile_px, (row_max - row_min + 1) * tile_px))
        with concurrent.futures.ThreadPoolExecutor(max_workers=JP_MAX_WORKERS) as pool:
            for r, col, b in pool.map(fetch_tile, tiles):
                tile_im = Image.open(io.BytesIO(b), formats=("JPEG", "PNG")).convert("RGB")
                canvas.paste(tile_im, ((col - col_min) * tile_px, (r - row_min) * tile_px))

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
            progress(f"Orthophoto (GSI), cell {i + 1} of {len(cells)} ({len(tiles)} tiles)")
    return out


class JapanProvider(Provider):
    """Japan (dynamic UTM 51N-55N, default EPSG:32654) using keyless GSI XYZ tiles."""

    code = "jp"
    name = "Japan"
    crs_epsg = 32654
    lon_bounds = (122.9, 154.0)
    lat_bounds = (24.0, 45.6)
    attribution = "© OpenStreetMap contributors (ODbL) · © Geospatial Information Authority of Japan (GSI) · Overture Maps Foundation"

    def __init__(self):
        self.used_fallback_dem = False

    def bind_track(self, lonlat) -> "JapanProvider":
        arr = np.asarray(lonlat, dtype=float)
        if len(arr):
            mean_lon = float(arr[:, 0].mean())
            zone = int((mean_lon + 180.0) // 6.0) + 1
            self.crs_epsg = 32600 + zone
        return self

    def relief(self, bounds: sources.Box, step: float = 5.0, progress=None) -> np.ndarray:
        out = np.full((round(bounds.high / step) + 1, round(bounds.width / step) + 1), np.nan, "float32")
        cells = list(bounds.grid_cells(JP_RELIEF_CELL))
        tiers = (
            (JP_DEM5A_URL, 15, "dem5a_png"),
            (JP_DEM5B_URL, 15, "dem5b_png"),
            (JP_DEM10_URL, 14, "dem_png"),
        )
        for i, c in enumerate(cells):
            rows = round(c.high / step) + 1
            cols = round(c.width / step) + 1
            cache_file = sources.CACHE / f"{sources._cache_key('jp-dem', [c.x0, c.y0, c.x1, c.y1, step, self.crs_epsg], None)}.npy"
            if cache_file.exists():
                q = np.load(cache_file).astype("float32")
                if q.shape == (rows, cols):
                    f, k = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
                    out[f : f + rows, k : k + cols] = q
                    if progress:
                        progress(f"Relief (GSI DEM), {i + 1} of {len(cells)} (cached)")
                    continue

            q = np.full((rows, cols), np.nan, "float32")
            for url_tmpl, zoom, label in tiers:
                if np.isfinite(q).all():
                    break
                try:
                    layer_q = _fetch_gsi_dem_cell_layer(url_tmpl, zoom, c, rows, cols, self.crs_epsg, progress=progress)
                    fill_mask = ~np.isfinite(q) & np.isfinite(layer_q)
                    if fill_mask.any():
                        q[fill_mask] = layer_q[fill_mask]
                        if progress:
                            progress(f"Relief (GSI {label}), cell {i + 1} of {len(cells)}: {100.0 * np.isfinite(q).mean():.0f}% covered")
                except Exception as e:
                    if progress:
                        progress(f"GSI {label} unavailable ({sources._error_summary(e)}), trying next tier...")

            if not np.isfinite(q).all():
                self.used_fallback_dem = True
                if "Elevation Tiles (AWS/Mapzen)" not in self.attribution:
                    self.attribution += " · Elevation Tiles (AWS/Mapzen)"
                fb = _fetch_terrarium_relief(c, step, progress=progress, crs_epsg=self.crs_epsg)
                q = np.where(np.isfinite(q), q, fb)

            sources.CACHE.mkdir(parents=True, exist_ok=True)
            tmp = cache_file.with_suffix(".part.npy")
            np.save(tmp, q)
            tmp.rename(cache_file)
            f, k = round((c.y0 - bounds.y0) / step), round((c.x0 - bounds.x0) / step)
            out[f : f + rows, k : k + cols] = q
        return sources.fill_holes(out, x0=bounds.x0, y0=bounds.y0, step=step)

    def orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray:
        return _fetch_jp_ortho(bounds, 1, self.crs_epsg, progress=progress)

    def far_orthophoto(self, bounds: sources.Box, progress=None) -> np.ndarray:
        return _fetch_jp_ortho(bounds, 10, self.crs_epsg, progress=progress)


PROVIDERS: dict[str, type[Provider]] = {
    "pt": PortugalProvider,
    "ch": SwitzerlandProvider,
    "es": SpainProvider,
    "fr": FranceProvider,
    "jp": JapanProvider,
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
        return get_provider(country).bind_track(lonlat)
    scored = [(cls().fraction_inside(lonlat), _provider_area(cls()), cls) for cls in PROVIDERS.values()]
    # Highest fraction wins; on ties (e.g., Portugal inside Spain's bbox), prefer the smaller/more specific boundary.
    scored.sort(key=lambda t: (-t[0], t[1]))
    if scored and scored[0][0] > 0.5:
        return scored[0][2]().bind_track(lonlat)
    raise sources.NoData("This area is not in a supported country (currently Spain, France, Portugal, Switzerland and Japan)")
