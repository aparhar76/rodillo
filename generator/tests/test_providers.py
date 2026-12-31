import io
import json

import numpy as np
import pytest

from generator import providers as P
from generator import sources as F
from generator import terrain


class R:
    def __init__(self, content, status_code=200, headers=None):
        self.content, self.status_code, self.headers = content, status_code, headers or {}


@pytest.fixture
def net(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "CACHE", tmp_path)
    monkeypatch.setattr(F, "_last_request_at", 0.0)
    monkeypatch.setattr(F.time, "sleep", lambda s: pauses.append(s))
    pauses, requested, plan = [], [], {}

    def ask(url, params, data):
        requested.append((url, params, data))
        return plan["f"](url, params, data, len(requested))

    monkeypatch.setattr(F, "_request", ask)
    return type("Net", (), dict(requested=requested, pauses=pauses, plan=plan))


def test_detect_provider_spain_france_override_and_unsupported():
    # Cantabrian coast (Spain)
    es = P.detect_provider([(-4.4, 43.39), (-4.3, 43.38)])
    assert es.code == "es" and es.crs_epsg == 25830

    # Alpe d'Huez (France)
    fr = P.detect_provider([(6.04, 45.06), (6.07, 45.09)])
    assert fr.code == "fr" and fr.crs_epsg == 2154

    # Corsica (France)
    corsica = P.detect_provider([(9.15, 42.30), (9.20, 42.35)])
    assert corsica.code == "fr"

    # Explicit override for border rides
    assert P.detect_provider([(0.5, 42.7), (0.55, 42.75)], country="fr").code == "fr"
    assert P.detect_provider([(0.5, 42.7), (0.55, 42.75)], country="es").code == "es"

    # Unsupported country
    with pytest.raises(F.NoData, match="not in a supported country"):
        P.detect_provider([(2.35, 48.85), (15.0, 60.0)])  # half outside
    with pytest.raises(F.NoData, match="not in a supported country"):
        P.detect_provider([(139.7, 35.6), (139.8, 35.7)])  # Tokyo
    with pytest.raises(F.NoData, match="Unsupported country"):
        P.get_provider("zz")


def test_france_epsg_2154_roundtrip():
    fr = P.FranceProvider()
    lonlat = np.array([[6.068, 45.092], [2.352, 48.856]])
    xy = fr.to_projected(lonlat)
    assert xy.shape == (2, 2)
    # Lambert-93 coordinates in metropolitan France are roughly x in 100k..1.25M, y in 6.0M..7.1M
    assert np.all((xy[:, 0] > 100_000) & (xy[:, 0] < 1_300_000))
    assert np.all((xy[:, 1] > 6_000_000) & (xy[:, 1] < 7_200_000))
    lon2, lat2 = fr.to_wgs84(xy)
    assert np.allclose(lon2, lonlat[:, 0], atol=1e-5)
    assert np.allclose(lat2, lonlat[:, 1], atol=1e-5)


def test_france_relief_parses_geotiff_and_masks_minus_99999(net):
    import tifffile

    raw = np.full((10, 10), 1200.0, dtype="float32")
    raw[3, 4] = -99999.0  # IGN nodata hole inside valid terrain
    raw[0, :] = 1500.0  # north row -> should land at south-up last row
    buf = io.BytesIO()
    tifffile.imwrite(buf, raw)
    tif_bytes = buf.getvalue()

    net.plan["f"] = lambda u, p, d, n: R(tif_bytes)
    fr = P.FranceProvider()
    logs = []
    # 45x45 m box at step 5 => 10x10 nodes
    z = fr.relief(F.Box(940000, 6448000, 940045, 6448045), step=5.0, progress=logs.append)
    assert z.shape == (10, 10)
    assert np.isfinite(z).all()
    assert z[-1, 0] == pytest.approx(1500.0)  # north row flipped to top
    assert z[0, 0] == pytest.approx(1200.0)
    assert any("Relief, 1 of 1" in m for m in logs)


def test_france_wmts_orthophoto_stitches_warps_and_caches_cells(net):
    from PIL import Image

    def make_tile():
        b = io.BytesIO()
        Image.new("RGB", (256, 256), (90, 130, 80)).save(b, "JPEG")
        return b.getvalue()

    net.plan["f"] = lambda u, p, d, n: R(make_tile())
    fr = P.FranceProvider()
    logs = []
    bounds = F.Box(940000, 6448000, 940256, 6448256)
    img = fr.orthophoto(bounds, progress=logs.append, use_wmts=True)
    assert img.shape == (256, 256, 3)
    assert any("France WMTS" in m and "cell 1 of 1" in m for m in logs)
    assert len(list(F.CACHE.glob("*.img"))) == 1

    # Re-run reuses cached stitched cell with zero network requests.
    net.requested.clear()
    logs.clear()
    img2 = fr.orthophoto(bounds, progress=logs.append, use_wmts=True)
    assert img2.shape == (256, 256, 3)
    assert net.requested == []
    assert any("(cached)" in m for m in logs)


def test_france_orthophoto_falls_back_to_wms_on_wmts_failure(net):
    from PIL import Image

    def make_jpg(w, h):
        b = io.BytesIO()
        Image.new("RGB", (w, h), (70, 100, 60)).save(b, "JPEG")
        return b.getvalue()

    def handle(u, p, d, n):
        if u == P.FR_WMTS:
            return R(b"down", 503)
        return R(make_jpg(p["WIDTH"], p["HEIGHT"]))

    net.plan["f"] = handle
    fr = P.FranceProvider()
    logs = []
    img = fr.orthophoto(F.Box(940000, 6448000, 940200, 6448200), progress=logs.append, use_wmts=True)
    assert img.shape == (200, 200, 3)
    assert any("falling back to WMS" in m for m in logs)
    wms_reqs = [p for u, p, _ in net.requested if u == P.FR_WMS]
    assert wms_reqs and wms_reqs[0]["CRS"] == "EPSG:2154"


def test_land_cover_without_lidar():
    aerial = np.full((200, 200, 3), [70, 130, 50], dtype="uint8")  # bright green meadow
    aerial[:60, :60] = [20, 60, 25]  # dark textured woodland area
    cover = terrain.land_cover(aerial, lidar=None, step=2.5)
    assert cover.shape == (80, 80)
    assert cover.dtype == np.uint8
    assert not ((cover == terrain.WATER) | (cover == terrain.BUILT_UP)).any()


def test_bdtopo_buildings_mapping_and_osm_crs():
    bounds = F.Box(940000, 6448000, 941000, 6449000)
    features = [
        {
            "type": "Feature",
            "id": "batiment.123",
            "properties": {
                "nombre_d_etages": 3,
                "hauteur": 10.5,
                "usage_1": "Résidentiel",
                "date_d_apparition": "1985-01-01",
            },
            "geometry": {
                "type": "Polygon",
                "coordinates": [
                    [
                        [940100, 6448100],
                        [940120, 6448100],
                        [940120, 6448110],
                        [940100, 6448110],
                        [940100, 6448100],
                    ]
                ],
            },
        },
        {
            "type": "Feature",
            "id": "batiment.outside",
            "properties": {"nombre_d_etages": 2},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[950000, 6448100], [950020, 6448100], [950020, 6448110], [950000, 6448110], [950000, 6448100]]],
            },
        },
    ]
    houses = P._map_bdtopo_buildings(features, bounds)
    assert len(houses) == 1
    h = houses[0]
    assert h["id"].startswith("fr-")
    assert h["n"] == 3
    assert h["h"] == 10.5
    assert h["usage"] == "dwelling"
    assert h["year"] == 1985
    assert h["footprint"].shape == (4, 2)

    q = F._overpass_query(bounds, crs_epsg=2154)
    # Alpe d'Huez area is around 45N, 6E
    assert "(45." in q and ",6." in q
