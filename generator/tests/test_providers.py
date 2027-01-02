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
        P.detect_provider([(151.2, -33.86), (151.3, -33.85)])  # Sydney (unsupported)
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


@pytest.mark.parametrize(
    "lon,lat,expected",
    [
        # Portugal
        (-8.629, 41.157, "pt"),  # Porto
        (-9.139, 38.722, "pt"),  # Lisbon
        (-9.388, 38.798, "pt"),  # Sintra
        (-7.613, 40.322, "pt"),  # Serra da Estrela
        (-7.788, 41.163, "pt"),  # Douro Valley (Peso da Régua)
        (-7.930, 37.019, "pt"),  # Algarve (Faro)
        # Spain (including border cities near Portugal)
        (-8.720, 42.240, "es"),  # Vigo (Galicia)
        (-8.814, 42.515, "es"),  # Cambados (Galicia)
        (-6.970, 38.879, "es"),  # Badajoz (Extremadura)
        (-5.984, 37.389, "es"),  # Seville (Andalusia)
        (-6.940, 37.261, "es"),  # Huelva (Andalusia)
        (-5.435, 43.481, "es"),  # Villaviciosa (Asturias)
        (1.837, 41.593, "es"),  # Montserrat (Catalonia)
        # France
        (6.068, 45.092, "fr"),  # Alpe d'Huez
        (6.408, 45.064, "fr"),  # Col du Galibier
        (9.150, 42.300, "fr"),  # Corsica
    ],
)
def test_detect_provider_polygon_cities(lon, lat, expected):
    assert P.detect_provider([(lon, lat)]).code == expected


def test_portugal_override_and_epsg_3763_roundtrip():
    assert P.detect_provider([(-6.970, 38.879)], country="pt").code == "pt"
    pt = P.PortugalProvider()
    lonlat = np.array([[-9.139, 38.722], [-8.629, 41.157], [-7.613, 40.322]])
    xy = pt.to_projected(lonlat)
    assert xy.shape == (3, 2)
    lon2, lat2 = pt.to_wgs84(xy)
    assert np.allclose(lon2, lonlat[:, 0], atol=1e-5)
    assert np.allclose(lat2, lonlat[:, 1], atol=1e-5)


def test_decode_terrarium():
    # Elevation 0 m => 32768 = 128*256 + 0 + 0
    zero = np.array([[[128, 0, 0]]], dtype="uint8")
    assert P.decode_terrarium(zero)[0, 0] == pytest.approx(0.0)
    # Elevation 1000.5 m => 33768.5 = 131*256 + 232 + 128/256
    elev = np.array([[[131, 232, 128]]], dtype="uint8")
    assert P.decode_terrarium(elev)[0, 0] == pytest.approx(1000.5)


def test_portugal_relief_terrarium_fallback_and_cache(net, monkeypatch):
    from PIL import Image

    monkeypatch.delenv("DGT_USER", raising=False)
    monkeypatch.delenv("DGT_PASSWORD", raising=False)

    def make_terrarium_png():
        b = io.BytesIO()
        Image.new("RGB", (256, 256), (131, 232, 128)).save(b, "PNG")  # 1000.5 m
        return b.getvalue()

    net.plan["f"] = lambda u, p, d, n: R(make_terrarium_png())
    pt = P.PortugalProvider()
    logs = []
    bounds = F.Box(-80000, -100000, -79800, -99800)
    z = pt.relief(bounds, step=5.0, progress=logs.append)
    assert z.shape == (41, 41)
    assert np.allclose(z, 1000.5, atol=0.1)
    assert pt.used_fallback_dem is True
    assert "Elevation Tiles (AWS/Mapzen)" in pt.attribution
    assert any("keyless Terrarium DEM fallback" in m for m in logs)

    # Second run hits cached .npy cell with zero network requests.
    net.requested.clear()
    logs.clear()
    z2 = pt.relief(bounds, step=5.0, progress=logs.append)
    assert z2.shape == (41, 41)
    assert net.requested == []
    assert any("(cached)" in m for m in logs)


def test_portugal_relief_uses_local_dgt_mdt_geotiff_mosaic(net, monkeypatch):
    import tifffile

    monkeypatch.delenv("DGT_USER", raising=False)
    monkeypatch.delenv("DGT_PASSWORD", raising=False)
    mdt_dir = F.CACHE / "pt_mdt"
    mdt_dir.mkdir(parents=True, exist_ok=True)
    raw = np.full((10, 10), 750.0, dtype="float32")
    raw[2, 2] = -99999.0  # nodata hole filled by fill_holes
    raw[0, :] = 820.0  # north row -> south-up top row
    tif_path = mdt_dir / "MDT-2m-sample.tif"
    tifffile.imwrite(
        tif_path,
        raw,
        extratags=[
            (33550, "d", 3, (10.0, 10.0, 0.0), True),  # ModelPixelScaleTag
            (33922, "d", 6, (0.0, 0.0, 0.0, 0.0, 100.0, 0.0), True),  # ModelTiepointTag
        ],
    )
    pt = P.PortugalProvider()
    z = pt.relief(F.Box(0, 0, 100, 100), step=10.0)
    assert z.shape == (11, 11)
    assert np.isfinite(z).all()
    assert pt.used_fallback_dem is False
    assert net.requested == []


def test_portugal_orthophoto_and_far_orthophoto_fallback(net):
    from PIL import Image

    def make_jpg(w, h, color):
        b = io.BytesIO()
        Image.new("RGB", (w, h), color).save(b, "JPEG")
        return b.getvalue()

    def handle(u, p, d, n):
        if u == P.PT_WMS_2025 and p["WIDTH"] == 800:
            return R(make_jpg(p["WIDTH"], p["HEIGHT"], (255, 255, 255)))  # blank scale-limited frame
        return R(make_jpg(p["WIDTH"], p["HEIGHT"], (90, 120, 70)))

    net.plan["f"] = handle
    pt = P.PortugalProvider()
    bounds = F.Box(-80000, -100000, -76000, -96000)  # 4x4 km
    logs = []
    near = pt.orthophoto(bounds, progress=logs.append)
    assert near.shape == (4000, 4000, 3)
    assert len(list(F.CACHE.glob("*.img"))) == 1

    far = pt.far_orthophoto(bounds, progress=logs.append)
    assert far.shape == (400, 400, 3)
    assert any(u == P.PT_WMS_2018 for u, _, _ in net.requested)
    assert any("Far orthophoto (DGT)" in m for m in logs)


def test_dgt_cookie_session_stac_pagination_and_refresh(tmp_path, monkeypatch):
    import requests
    import tifffile

    monkeypatch.setattr(F, "CACHE", tmp_path)
    monkeypatch.setattr(P, "_dgt_session_cache", {})
    monkeypatch.setenv("DGT_USER", "rider@example.com")
    monkeypatch.setenv("DGT_PASSWORD", "secret-pw")

    raw = np.full((10, 10), 420.0, dtype="float32")
    tif_buf = io.BytesIO()
    tifffile.imwrite(
        tif_buf,
        raw,
        extratags=[
            (33550, "d", 3, (10.0, 10.0, 0.0), True),
            (33922, "d", 6, (0.0, 0.0, 0.0, 0.0, 100.0, 0.0), True),
        ],
    )
    tif_bytes = tif_buf.getvalue()

    download_attempts = {"tile2": 0}
    login_count = {"n": 0}

    class FakeResp:
        def __init__(self, content, status_code=200, headers=None, url=""):
            self.content = content if isinstance(content, bytes) else content.encode("utf-8")
            self.text = self.content.decode("utf-8", errors="ignore")
            self.status_code = status_code
            self.headers = headers or {}
            self.url = url

    class FakeSession:
        def __init__(self):
            self.headers = {}
            self.cookies = {}

        def get(self, url, params=None, headers=None, allow_redirects=True, timeout=None):
            if url == P.PT_CDD_AUTH_URL:
                assert params["client_id"] == "aai-oidc-dgt"
                assert params["redirect_uri"] == "https://cdd.dgterritorio.gov.pt/auth/callback"
                login_html = (
                    '<html><body><form action="/realms/dgterritorio/login-actions/authenticate?tab_id=abc" method="post">'
                    '<input type="hidden" name="credentialId" value="" />'
                    '<input name="username" /><input name="password" type="password" />'
                    "</form></body></html>"
                )
                return FakeResp(login_html, url=url)
            if url.endswith("/download/hash1"):
                assert not (headers and "Authorization" in headers)
                return FakeResp(tif_bytes, url=url)
            if url.endswith("/download/hash2"):
                download_attempts["tile2"] += 1
                if download_attempts["tile2"] == 1:
                    # Simulate expired session returning HTML login page instead of TIFF bytes.
                    return FakeResp("<html>login</html>", status_code=200, url=url)
                return FakeResp(tif_bytes, url=url)
            raise AssertionError(f"Unexpected GET {url}")

        def post(self, url, data=None, json=None, headers=None, allow_redirects=True, timeout=None):
            if "login-actions/authenticate" in url:
                assert allow_redirects is True
                assert data["username"] == "rider@example.com"
                assert data["password"] == "secret-pw"
                login_count["n"] += 1
                self.cookies["connect.sid"] = "sess-cookie"
                return FakeResp("ok", url="https://cdd.dgterritorio.gov.pt/auth/callback")
            if json == {"page": 2}:
                return FakeResp(
                    '{"features":[{"id":"tile2","assets":{"Data":{"href":"https://cdd.dgterritorio.gov.pt/dgt-be/v1/download/hash2"}}}]}'
                )
            if url == P.PT_CDD_STAC_URL:
                assert not (headers and "Authorization" in headers)
                return FakeResp(
                    '{"features":[{"id":"tile1","assets":{"Data":{"href":"https://cdd.dgterritorio.gov.pt/dgt-be/v1/download/hash1"}}}],'
                    '"links":[{"rel":"next","method":"POST","href":"https://cdd.dgterritorio.gov.pt/dgt-be/v1/search","body":{"page":2}}]}'
                )
            raise AssertionError(f"Unexpected POST {url}")

    monkeypatch.setattr(requests, "Session", FakeSession)
    logs = []
    paths = P._fetch_dgt_stac_tiles("MDT-2m", F.Box(0, 0, 100, 100), 3763, tmp_path / "pt_mdt", progress=logs.append)
    assert len(paths) == 2 and all(p.read_bytes() == tif_bytes for p in paths)
    assert login_count["n"] == 2  # initial login + 1 refresh after non-TIFF response on tile2
    assert download_attempts["tile2"] == 2
    assert any("DGT MDT-2m, tile 2 of 2" in m for m in logs)


def test_dgt_stac_empty_logs_diagnostic_message(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "CACHE", tmp_path)
    monkeypatch.setenv("DGT_USER", "rider@example.com")
    monkeypatch.setenv("DGT_PASSWORD", "secret-pw")

    class EmptyResp:
        status_code = 200
        content = b'{"features":[]}'

    class FakeSession:
        def post(self, *a, **kw):
            return EmptyResp()

    monkeypatch.setattr(P, "_dgt_session_cache", {"session": FakeSession()})
    logs = []
    paths = P._fetch_dgt_stac_tiles("MDT-2m", F.Box(0, 0, 100, 100), 3763, tmp_path / "pt_mdt", progress=logs.append)
    assert paths == []
    assert any("returned 0 tiles for MDT-2m" in m for m in logs)


@pytest.mark.parametrize(
    "lon,lat,expected",
    [
        # Switzerland & Liechtenstein
        (8.541, 47.377, "ch"),  # Zurich
        (7.447, 46.948, "ch"),  # Bern
        (6.143, 46.204, "ch"),  # Geneva
        (7.863, 46.686, "ch"),  # Interlaken
        (8.594, 46.635, "ch"),  # Andermatt (Gotthard/Furka/Susten)
        (9.835, 46.491, "ch"),  # St. Moritz
        (9.521, 47.141, "ch"),  # Vaduz (Liechtenstein)
        # French border cities
        (6.869, 45.924, "fr"),  # Chamonix
        (6.129, 45.899, "fr"),  # Annecy
        (7.358, 48.079, "fr"),  # Colmar (Alsace)
        (4.836, 45.764, "fr"),  # Lyon
    ],
)
def test_detect_provider_switzerland_vs_france(lon, lat, expected):
    assert P.detect_provider([(lon, lat)]).code == expected


def test_switzerland_override_and_epsg_2056_roundtrip():
    assert P.detect_provider([(6.869, 45.924)], country="ch").code == "ch"
    ch = P.SwitzerlandProvider()
    lonlat = np.array([[8.541, 47.377], [6.143, 46.204], [8.594, 46.635]])
    xy = ch.to_projected(lonlat)
    assert xy.shape == (3, 2)
    # LV95 bounds: easting ~2.48M..2.84M, northing ~1.07M..1.30M
    assert np.all((xy[:, 0] > 2_450_000) & (xy[:, 0] < 2_860_000))
    assert np.all((xy[:, 1] > 1_050_000) & (xy[:, 1] < 1_320_000))
    lon2, lat2 = ch.to_wgs84(xy)
    assert np.allclose(lon2, lonlat[:, 0], atol=1e-5)
    assert np.allclose(lat2, lonlat[:, 1], atol=1e-5)


def test_swisstopo_stac_pagination_and_2m_cog_selection(tmp_path, monkeypatch):
    import tifffile

    monkeypatch.setattr(F, "CACHE", tmp_path)
    raw = np.full((10, 10), 1450.0, dtype="float32")
    tif_buf = io.BytesIO()
    tifffile.imwrite(
        tif_buf,
        raw,
        extratags=[
            (33550, "d", 3, (10.0, 10.0, 0.0), True),
            (33922, "d", 6, (0.0, 0.0, 0.0, 2_600_000.0, 1_200_100.0, 0.0), True),
        ],
    )
    tif_bytes = tif_buf.getvalue()

    requested_urls = []

    class FakeResp:
        def __init__(self, content, status_code=200):
            self.content = content if isinstance(content, bytes) else content.encode("utf-8")
            self.status_code = status_code

    class FakeSession:
        def get(self, url, timeout=None):
            requested_urls.append(url)
            if "page=2" in url:
                return FakeResp(
                    '{"features":[{"id":"t2","assets":{'
                    '"hi":{"href":"https://data.geo.admin.ch/t2_0.5_2056_5728.tif","eo:gsd":0.5},'
                    '"lo":{"href":"https://data.geo.admin.ch/t2_2_2056_5728.tif","eo:gsd":2.0}}}]}'
                )
            if url.startswith(P.CH_STAC_BASE):
                return FakeResp(
                    '{"features":[{"id":"t1","assets":{'
                    '"hi":{"href":"https://data.geo.admin.ch/t1_0.5_2056_5728.tif","eo:gsd":0.5},'
                    '"lo":{"href":"https://data.geo.admin.ch/t1_2_2056_5728.tif","eo:gsd":2.0}}}],'
                    '"links":[{"rel":"next","href":"https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items?page=2"}]}'
                )
            return FakeResp(tif_bytes)

    monkeypatch.setattr(F, "_session", lambda: FakeSession())
    monkeypatch.setattr(F, "_request", lambda u, p, d: FakeResp(tif_bytes))

    paths = P._fetch_swisstopo_stac_tiles(
        P.CH_ALTI3D_COLLECTION, F.Box(2_600_000, 1_200_000, 2_600_100, 1_200_100), tmp_path / "ch_alti3d"
    )
    assert len(paths) == 2
    assert all(p.exists() and p.name.endswith("-2m.tif") for p in paths)
    # 0.5 m COGs must never be selected/downloaded
    assert P._select_swisstopo_cog_asset({"hi": {"href": "x_0.5_2056_5728.tif", "eo:gsd": 0.5}}) is None


def test_switzerland_wmts_orthophoto_time_current_and_cell_cache(net):
    from PIL import Image

    cap_xml = f"""<?xml version="1.0" encoding="UTF-8"?>
    <Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1">
      <Contents>
        <TileMatrixSet>
          <ows:Identifier>2056</ows:Identifier>
          <TileMatrix>
            <ows:Identifier>20</ows:Identifier>
            <ScaleDenominator>{1.0 / 0.00028:.6f}</ScaleDenominator>
            <TopLeftCorner>2420000 1350000</TopLeftCorner>
            <TileWidth>256</TileWidth>
            <TileHeight>256</TileHeight>
            <MatrixWidth>2000</MatrixWidth>
            <MatrixHeight>2000</MatrixHeight>
          </TileMatrix>
        </TileMatrixSet>
      </Contents>
    </Capabilities>""".encode()

    def make_tile():
        b = io.BytesIO()
        Image.new("RGB", (256, 256), (95, 130, 85)).save(b, "JPEG")
        return b.getvalue()

    def handle(u, p, d, n):
        if u == P.CH_WMTS_CAPS:
            return R(cap_xml)
        assert "/default/current/2056/" in u
        assert u.endswith(".jpeg")
        return R(make_tile())

    net.plan["f"] = handle
    ch = P.SwitzerlandProvider()
    bounds = F.Box(2_600_000, 1_200_000, 2_600_256, 1_200_256)
    logs = []
    img = ch.orthophoto(bounds, progress=logs.append, use_wmts=True)
    assert img.shape == (256, 256, 3)
    assert len(list(F.CACHE.glob("*.img"))) == 1
    assert any("swisstopo WMTS" in m and "cell 1 of 1" in m for m in logs)

    # Second run hits the stitched cell cache with zero network requests.
    net.requested.clear()
    logs.clear()
    img2 = ch.orthophoto(bounds, progress=logs.append, use_wmts=True)
    assert img2.shape == (256, 256, 3)
    assert net.requested == []
    assert any("(cached)" in m for m in logs)


def test_switzerland_house_heights_dsm_minus_dtm_and_nodata_fallback(tmp_path, monkeypatch):
    import tifffile

    monkeypatch.setattr(F, "CACHE", tmp_path)

    def make_tif(val):
        buf = io.BytesIO()
        raw = np.full((10, 10), val, dtype="float32")
        tifffile.imwrite(
            buf,
            raw,
            extratags=[
                (33550, "d", 3, (10.0, 10.0, 0.0), True),
                (33922, "d", 6, (0.0, 0.0, 0.0, 2_600_000.0, 1_200_100.0, 0.0), True),
            ],
        )
        p = tmp_path / f"sample-{val}.tif"
        p.write_bytes(buf.getvalue())
        return p

    dtm = make_tif(500.0)
    dsm = make_tif(512.5)
    monkeypatch.setattr(
        P,
        "_fetch_swisstopo_stac_tiles",
        lambda col, bounds, cache_dir: [dtm] if col == P.CH_ALTI3D_COLLECTION else [dsm],
    )
    ch = P.SwitzerlandProvider()
    h = ch.house_heights(F.Box(2_600_000, 1_200_000, 2_600_100, 1_200_100), step=10.0)
    assert h.shape == (10, 10)
    assert np.allclose(h, 12.5)

    # Degrades cleanly to NoData when swissSURFACE3D has no 2 m asset.
    monkeypatch.setattr(P, "_fetch_swisstopo_stac_tiles", lambda col, bounds, cache_dir: [] if col == P.CH_SURFACE3D_COLLECTION else [dtm])
    with pytest.raises(F.NoData, match="swissSURFACE3D"):
        ch.house_heights(F.Box(2_600_000, 1_200_000, 2_600_100, 1_200_100), step=10.0)


@pytest.mark.parametrize(
    "lon,lat,expected_epsg",
    [
        (139.692, 35.690, 32654),  # Tokyo
        (135.768, 35.012, 32653),  # Kyoto
        (135.502, 34.694, 32653),  # Osaka
        (135.168, 34.230, 32653),  # Wakayama
        (130.402, 33.590, 32652),  # Fukuoka
        (141.354, 43.062, 32654),  # Sapporo
        (145.580, 43.330, 32655),  # Eastern Hokkaido (Nemuro)
    ],
)
def test_detect_provider_japan_dynamic_utm_epsg(lon, lat, expected_epsg):
    p = P.detect_provider([(lon, lat)])
    assert p.code == "jp"
    assert p.crs_epsg == expected_epsg
    # Explicit --country jp override also binds the dynamic UTM zone
    p2 = P.detect_provider([(lon, lat)], country="jp")
    assert p2.code == "jp" and p2.crs_epsg == expected_epsg


def test_decode_gsi_png_values_and_nodata():
    rgb = np.array(
        [
            [
                [0, 0, 0],        # 0.0 m
                [0, 0, 100],      # +1.0 m
                [128, 0, 0],      # NoData (2**23) -> NaN
                [255, 255, 156],  # -1.0 m (2**24 - 100)
            ]
        ],
        dtype="uint8",
    )
    elev = P.decode_gsi_png(rgb)
    assert elev[0, 0] == pytest.approx(0.0)
    assert elev[0, 1] == pytest.approx(1.0)
    assert np.isnan(elev[0, 2])
    assert elev[0, 3] == pytest.approx(-1.0)


def test_japan_relief_404_immediate_fallthrough_and_compositing(net):
    from PIL import Image

    def gsi_png(r, g, b):
        buf = io.BytesIO()
        Image.new("RGB", (256, 256), (r, g, b)).save(buf, "PNG")
        return buf.getvalue()

    def handle(u, p, d, n):
        if "dem5a_png" in u:
            return R(b"missing", status_code=404)
        if "dem5b_png" in u:
            # Return NoData tile (128, 0, 0) so dem_png must fill it
            return R(gsi_png(128, 0, 0))
        if "dem_png" in u:
            return R(gsi_png(0, 19, 136))  # 5000 * 0.01 = 50.0 m
        raise AssertionError(f"Unexpected URL: {u}")

    net.plan["f"] = handle
    jp = P.JapanProvider().bind_track([(139.692, 35.690)])
    bounds = F.Box(380000, 3950000, 380200, 3950200)
    logs = []
    z = jp.relief(bounds, step=5.0, progress=logs.append)
    assert z.shape == (41, 41)
    assert np.allclose(z, 50.0, atol=0.1)
    assert jp.used_fallback_dem is False
    # Critical: HTTP 404 on dem5a_png must NOT sleep/retry
    assert net.pauses == []
    assert any("dem5a_png" in u for u, _, _ in net.requested)
    assert any("dem5b_png" in u for u, _, _ in net.requested)
    assert any("dem_png" in u for u, _, _ in net.requested)


def test_japan_orthophoto_fetches_and_caches_cells(net):
    from PIL import Image

    def make_jpg():
        buf = io.BytesIO()
        Image.new("RGB", (256, 256), (85, 115, 75)).save(buf, "JPEG")
        return buf.getvalue()

    net.plan["f"] = lambda u, p, d, n: R(make_jpg())
    jp = P.JapanProvider().bind_track([(135.768, 35.012)])  # Kyoto -> EPSG:32653
    assert jp.crs_epsg == 32653
    bounds = F.Box(570000, 3875000, 570256, 3875256)
    logs = []
    img = jp.orthophoto(bounds, progress=logs.append)
    assert img.shape == (256, 256, 3)
    assert len(list(F.CACHE.glob("*.img"))) == 1
    assert any("seamlessphoto" in u for u, _, _ in net.requested)

    # Second run hits the stitched cell cache with zero network requests.
    net.requested.clear()
    logs.clear()
    img2 = jp.orthophoto(bounds, progress=logs.append)
    assert img2.shape == (256, 256, 3)
    assert net.requested == []
    assert any("(cached)" in m for m in logs)
