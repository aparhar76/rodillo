"""Maps of anywhere: no network, with made-up tiles."""

import io

import numpy as np
import pytest

from generator import world as W
from generator import sources as F
from generator.terrain import MEADOW, ROADWAY, WATER, WOODLAND

ALPS = [(6.03, 45.05), (6.07, 45.09)]


def tile(height):
    from PIL import Image

    v = np.asarray(height, float) + 32768
    b = io.BytesIO()
    Image.fromarray(np.stack([v // 256, v % 256, (v % 1) * 256], 2).astype("uint8")).save(b, "PNG")
    return b.getvalue()


def test_zone_is_that_of_the_ride():
    assert W.zone(ALPS) == 32632 and W.zone([(-9.1, 38.7)]) == 32629 and W.zone([(151.2, -33.9)]) == 32756
    with pytest.raises(F.NoData):
        W.zone([(0, 85)])


def test_area_abroad_is_in_meters_of_its_zone():
    b = F.rectangle_area(ALPS, 1500, W.zone(ALPS))
    p = F.to_utm(ALPS, b.crs)
    assert b.crs == 32632 and next(b.grid_cells(1000)).crs == 32632
    assert (p.min(0) - 1500 >= (b.x0, b.y0)).all() and (p.max(0) + 1500 <= (b.x1, b.y1)).all()
    q = F._overpass_query(b)
    s, o, n, e = map(float, F._BBOX.search(q).groups())
    assert s < 45.05 < 45.09 < n and o < 6.03 < 6.07 < e


def test_relief_is_where_the_map_says(monkeypatch):
    """Each tile slopes up to the north by world pixel: the height of a node has to be that of its latitude."""

    def download(url, **_):
        y = int(url.rsplit("/", 1)[1].split(".")[0])
        rows = y * 256 + np.arange(256) + 0.5
        return tile(np.repeat((3000000 - rows)[:, None] * 0.001, 256, 1))

    monkeypatch.setattr(F, "download", download)
    b = F.rectangle_area(ALPS, 1500, W.zone(ALPS))
    z = W.relief(b, 50.0)
    p = (F.to_utm(ALPS, b.crs) - (b.x0, b.y0)) / 50
    for (lon, lat), (x, y) in zip(ALPS, p):
        row = (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * 2**W.ZOOM * 256
        assert z[round(y), round(x)] == pytest.approx((3000000 - row) * 0.001, abs=0.05)
    assert z.shape == (round(b.high / 50) + 1, round(b.width / 50) + 1)


def test_the_road_takes_the_recorded_climb_and_the_mountain_stays():
    z = np.full((200, 800), 100.0, "float32")
    x = np.arange(200, 3800, 5.0)
    p = np.c_[x, np.full(len(x), 500.0)]
    alt = 620 + 12 * np.exp(-(((x - 2000) / 120) ** 2))  # a bump the model does not have, on a barometer 520 m off
    r = W.follow_ride(z, 5.0, p, alt, np.ones(len(x), bool))
    assert r[100, 400] - r[100, 200] > 9
    assert np.allclose(r[150:], 100) and np.allclose(r[:50], 100)
    bridge = np.abs(x - 2000) > 400
    assert np.ptp(W.follow_ride(z, 5.0, p, alt, bridge)[100, 340:460]) < 2
    assert np.allclose(W.follow_ride(z, 5.0, p, None, bridge), z)


def test_without_altitude_the_road_is_evened_out():
    """A 7 % climb on a model that ripples 8 m every 120: ridden as it is, it would have ramps of over 25 %."""
    x = np.arange(200, 3800, 5.0)
    p = np.c_[x, np.full(len(x), 500.0)]
    c = np.arange(800) * 5.0
    z = np.tile(0.07 * c + 4 * np.sin(c * 2 * np.pi / 120), (200, 1)).astype("float32")
    row = lambda z: np.gradient(z[100], 5.0)[120:680] * 100
    assert row(z).max() > 25 and row(W.follow_ride(z, 5.0, p, None, np.ones(len(x), bool))).max() < 12


def test_ground_has_soft_edges_and_keeps_its_place(monkeypatch):
    c = np.full((60, 80), 30, "uint8")
    c[:, 40:], c[:20] = 10, 80
    monkeypatch.setattr(W, "_cover_classes", lambda b: c)
    cover, photo = W.ground(F.Box(0, 0, 800, 600, 32632))
    assert cover.shape == (240, 320) and photo.shape == (300, 400, 3)
    assert cover[160, 60] == MEADOW and cover[160, 260] == WOODLAND and cover[20, 160] == WATER
    edge = (cover[100:] == WOODLAND).argmax(1)
    assert 150 < edge.min() and edge.max() < 170 and len(set(edge.tolist())) > 3
    assert photo[200, 50].sum() > photo[200, 350].sum()  # meadow is lighter than woodland


def test_trees_change_with_height_and_latitude():
    g, mixes = W.forests(np.array([[0.0, 900.0, 2000.0]]), 46)
    assert [mixes[i - 1] for i in g[0]] == W.MIXES[1:]
    assert W.forests(np.array([[50.0]]), 40)[0][0, 0] == 1 and W.forests(np.array([[50.0]]), 68)[0][0, 0] == 4


def test_teeth_on_a_bank_are_relaxed_and_the_road_is_not_touched():
    k = np.arange(60) * 5.0
    z = np.tile(0.6 * k, (60, 1)).astype("float32")
    z[::2, 30:40] += 4  # teeth
    cover = np.full((80, 80), MEADOW, "uint8")
    cover[:, 20:24] = ROADWAY
    r = W.calm_slopes(z, 5.0, cover, 2.5, (10, 10))
    tooth = lambda z: np.abs(np.diff(z[20:40, 32:38], axis=0)).max()
    assert tooth(z) > 3.9 and tooth(r) < 0.5
    assert np.array_equal(r[:, :23], z[:, :23]) and np.array_equal(r[:10], z[:10])
