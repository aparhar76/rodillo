import io
import json

import numpy as np
import pytest

from generator import sources as F


class R:
    def __init__(self, content, status_code=200, headers=None):
        self.content, self.status_code, self.headers = content, status_code, headers or {}


@pytest.fixture
def street_net(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "CACHE", tmp_path)
    monkeypatch.setattr(F, "_last_request_at", 0.0)
    monkeypatch.setattr(F.time, "sleep", lambda s: pauses.append(s))
    monkeypatch.setattr(F, "_osm_from_extract", lambda query_text: None)  # the regional fallback is tested in test_extracto.py
    pauses, requested, plan = [], [], {}

    def ask(url, params, data):
        requested.append((url, params, data))
        return plan["f"](url, params, data, len(requested))

    monkeypatch.setattr(F, "_request", ask)
    return type("Red", (), dict(requested=requested, pauses=pauses, plan=plan))


FAR = [(-3.80, 42.20), (-3.70, 42.13)]


def test_rectangle_snaps_to_whole_kilometers():
    c = F.rectangle_area(FAR, 1500)
    assert all(v % 1000 == 0 for v in (c.x0, c.y0, c.x1, c.y1))
    p = F.to_utm(FAR)
    assert c.x0 <= p[:, 0].min() - 1500 and c.y1 >= p[:, 1].max() + 1500


def test_cells_cover_the_whole_rectangle():
    c = F.Box(0, 0, 13000, 10000)
    assert sum(k.km2 for k in c.grid_cells(4000)) == c.km2


def test_outside_spain():
    with pytest.raises(F.NoData, match="IGN maps"):
        F.rectangle_area([(2.35, 48.85), (2.4, 48.9)], 1500)


def image(params):
    from PIL import Image

    b = io.BytesIO()
    Image.new("RGB", (params["WIDTH"], params["HEIGHT"]), (90, 120, 60)).save(b, "PNG")
    return b.getvalue()


def test_retry_after_a_failed_cell_requests_only_the_missing_ones(street_net):
    bounds = F.Box(0, 0, 8000, 8000)
    street_net.plan["f"] = lambda u, p, d, n: R(image(p)) if n <= 2 else R(b"caido", 500)
    with pytest.raises(F.NoData, match="LiDAR map"):
        F.lidar(bounds)
    street_net.requested.clear()
    street_net.plan["f"] = lambda u, p, d, n: R(image(p))
    assert F.lidar(bounds).shape == (4000, 4000, 3)
    assert len(street_net.requested) == 2
    corners = {float(v) for _, p, _ in street_net.requested for v in p["BBOX"].split(",")}
    assert corners <= {0, 4000, 8000}


def test_osm_waits_after_a_429_and_switches_server(street_net):
    ok = json.dumps({"elements": [{"type": "way", "id": 1, "tags": {}}]}).encode()
    street_net.plan["f"] = lambda u, p, d, n: R(b"", 429) if n == 1 else R(ok)
    assert len(F.osm(F.Box(270000, 4680000, 272000, 4682000))) == 1
    assert street_net.pauses[0] == 30 and street_net.requested[0][0] != street_net.requested[1][0]
    assert list(F.CACHE.glob("*.txt"))


def test_osm_rejects_a_truncated_result(street_net):
    bad_value = json.dumps({"elements": [], "remark": "runtime error: Query timed out"}).encode()
    street_net.plan["f"] = lambda *a: R(bad_value)
    with pytest.raises(F.NoData, match="OpenStreetMap is not responding"):
        F.osm(F.Box(270000, 4680000, 272000, 4682000))
    assert not list(F.CACHE.glob("*.json"))


def test_relief_holes():
    z = np.ones((200, 200), "float32")
    z[50:52, 50:52] = np.nan
    assert np.isfinite(F.fill_holes(z)).all()
    z[:, :100] = np.nan
    with pytest.raises(F.NoData, match="Missing relief at"):
        F.fill_holes(z)


def test_image_of_another_size_is_rejected(street_net):
    street_net.plan["f"] = lambda u, p, d, n: R(image({"WIDTH": 10, "HEIGHT": 10}))
    with pytest.raises(F.NoData):
        F.lidar(F.Box(0, 0, 4000, 4000))
    assert not list(F.CACHE.glob("*.img"))


def test_neighboring_route_map_is_reused_only_if_it_covers(monkeypatch, tmp_path):
    monkeypatch.setattr(F, "CACHE", tmp_path)
    large, inside, outside = (
        F._overpass_query(F.Box(*c))
        for c in ((271000, 4681000, 274000, 4684000), (271500, 4681500, 272500, 4682500), (273000, 4681500, 275000, 4682500))
    )
    k = F._cache_key("osm", None, large)
    (tmp_path / f"{k}.json").write_text('{"elements": [{"type": "node", "id": 1}]}')
    (tmp_path / f"{k}.txt").write_text(f"time\nurl\n{large}\n")
    assert F._osm_neighbors(inside) == [{"type": "node", "id": 1}] and F._osm_neighbors(outside) is None
    monkeypatch.setattr(F, "_request", lambda *a: pytest.fail("there was no need to request it"))
    assert F._osm_cell(inside)[0]["id"] == 1


def test_retry_after_header_and_error_reason_in_nodata(street_net):
    logs = []
    street_net.plan["f"] = lambda u, p, d, n: R(b"rate limited", 429, headers={"Retry-After": "17"})
    with pytest.raises(F.NoData, match="HTTP 429"):
        F._with_retries(
            lambda: F._download_cached(F.PNOA, {"a": 1}, extension="img", delay=0.0),
            "the orthophoto",
            tries=3,
            log=logs.append,
        )
    assert street_net.pauses == [17.0, 17.0]
    assert len(logs) == 2 and "HTTP 429" in logs[0]


def test_non_retryable_404_fails_immediately(street_net):
    street_net.plan["f"] = lambda u, p, d, n: R(b"not found", 404)
    with pytest.raises(F.NoData, match="HTTP 404"):
        F._with_retries(
            lambda: F._download_cached(F.PNOA, {"a": 2}, extension="img", delay=0.0),
            "the orthophoto",
            tries=5,
        )
    assert len(street_net.requested) == 1
    assert street_net.pauses == []


def test_select_wmts_matrix_prefers_1_19_over_0_60():
    matrices = [
        {"id": "15", "res": 2.38},
        {"id": "16", "res": 1.19},
        {"id": "17", "res": 0.595},
    ]
    assert F._select_wmts_matrix(matrices, 1.0)["id"] == "16"
    assert F._select_wmts_matrix(matrices, 2.0)["id"] == "15"


def test_wmts_orthophoto_stitches_tiles_and_caches_cells_only(street_net):
    from PIL import Image

    # Include both ~1.19 m/px and ~0.60 m/px matrices to confirm 1.19 is selected for meters=1.
    cap_xml = f"""<?xml version="1.0" encoding="UTF-8"?>
    <Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1">
      <Contents>
        <TileMatrixSet>
          <ows:Identifier>EPSG:25830</ows:Identifier>
          <TileMatrix>
            <ows:Identifier>10</ows:Identifier>
            <ScaleDenominator>{10.0 / 0.00028:.6f}</ScaleDenominator>
            <TopLeftCorner>0 10000</TopLeftCorner>
            <TileWidth>256</TileWidth>
            <TileHeight>256</TileHeight>
            <MatrixWidth>10</MatrixWidth>
            <MatrixHeight>10</MatrixHeight>
          </TileMatrix>
          <TileMatrix>
            <ows:Identifier>16</ows:Identifier>
            <ScaleDenominator>{1.19 / 0.00028:.6f}</ScaleDenominator>
            <TopLeftCorner>0 10000</TopLeftCorner>
            <TileWidth>256</TileWidth>
            <TileHeight>256</TileHeight>
            <MatrixWidth>100</MatrixWidth>
            <MatrixHeight>100</MatrixHeight>
          </TileMatrix>
          <TileMatrix>
            <ows:Identifier>17</ows:Identifier>
            <ScaleDenominator>{0.595 / 0.00028:.6f}</ScaleDenominator>
            <TopLeftCorner>0 10000</TopLeftCorner>
            <TileWidth>256</TileWidth>
            <TileHeight>256</TileHeight>
            <MatrixWidth>200</MatrixWidth>
            <MatrixHeight>200</MatrixHeight>
          </TileMatrix>
        </TileMatrixSet>
      </Contents>
    </Capabilities>""".encode()

    def make_tile(r, c):
        b = io.BytesIO()
        Image.new("RGB", (256, 256), (r * 30, c * 40, 100)).save(b, "JPEG")
        return b.getvalue()

    def handle(u, p, d, n):
        if p.get("REQUEST") == "GetCapabilities":
            return R(cap_xml)
        return R(make_tile(int(p["TILEROW"]), int(p["TILECOL"])))

    street_net.plan["f"] = handle
    logs = []
    # 512x512 m box at top-left => 1 cell, 2x2 tiles at 1.19 m/px (span ~304.6 m/tile)
    img = F.orthophoto(F.Box(0, 9488, 512, 10000), progress=logs.append, use_wmts=True)
    assert img.shape == (512, 512, 3)
    assert any("matrix 16 (1.19 m/px)" in m for m in logs)
    assert any("cell 1 of 1 (4 tiles)" in m for m in logs)
    # Only ONE stitched cell .img file is written to cache (not 4 tile files).
    assert len(list(F.CACHE.glob("*.img"))) == 1
    assert street_net.pauses == []

    # Re-running hits the cached cell without requesting any tiles.
    street_net.requested.clear()
    logs.clear()
    img2 = F.orthophoto(F.Box(0, 9488, 512, 10000), progress=logs.append, use_wmts=True)
    assert img2.shape == (512, 512, 3)
    assert street_net.requested == []
    assert any("cell 1 of 1 (cached)" in m for m in logs)


def test_wmts_failure_falls_back_to_wms_with_subdivision(street_net):
    from PIL import Image

    def make_jpg(w, h):
        b = io.BytesIO()
        Image.new("RGB", (w, h), (80, 110, 70)).save(b, "JPEG")
        return b.getvalue()

    def handle(u, p, d, n):
        if u == F.PNOA_WMTS:
            return R(b"wmts down", 503)
        if p["WIDTH"] == 4000 and p["HEIGHT"] == 4000:
            return R(b"timeout", 504)
        return R(make_jpg(p["WIDTH"], p["HEIGHT"]))

    street_net.plan["f"] = handle
    logs = []
    img = F.orthophoto(F.Box(0, 0, 4000, 4000), progress=logs.append, use_wmts=True)
    assert img.shape == (4000, 4000, 3)
    sub_reqs = [p for u, p, _ in street_net.requested if u == F.PNOA and p["WIDTH"] == 2000]
    assert len(sub_reqs) == 4
    assert any("falling back to WMS" in m for m in logs)
    assert any("subdividing into 4 smaller requests" in m for m in logs)
    assert any("Orthophoto, 1 of 1" in m for m in logs)


def test_lidar_reports_per_cell_progress(street_net):
    street_net.plan["f"] = lambda u, p, d, n: R(image(p))
    logs = []
    bounds = F.Box(0, 0, 8000, 4000)
    assert F.lidar(bounds, progress=logs.append).shape == (2000, 4000, 3)
    assert logs == ["LiDAR map, 1 of 2", "LiDAR map, 2 of 2"]
    logs.clear()
    assert F.lidar(bounds, progress=logs.append).shape == (2000, 4000, 3)
    assert logs == ["LiDAR map, 1 of 2 (cached)", "LiDAR map, 2 of 2 (cached)"]
