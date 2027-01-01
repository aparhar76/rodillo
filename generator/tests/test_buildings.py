import io
import zipfile

import numpy as np
import pytest
from scipy.spatial import cKDTree

from generator import cadastre, buildings, sources
from generator.sources import Box

BOX_AREA = Box(271000, 4681000, 274000, 4684000)
on_frame = lambda x, y, a, b: np.array([(x, y), (x + a, y), (x + a, y + b), (x, y + b)], float)
house = lambda id, house, p, n=2, usage="dwelling", year=1950: {
    "id": id,
    "house": house,
    "footprint": p,
    "n": n,
    "usage": usage,
    "year": year,
}
FLAT_GRID = np.full((601, 601), 100, "float32")

from generator.buildings import describe


def gml(kind, ref, p, leftover_part):
    q = " ".join(f"{a} {b}" for a, b in [*p, p[0]])
    return f"<gml:featureMember><{kind}><base:localId>{ref}</base:localId><gml:exterior><gml:posList count='5'> {q}</gml:posList></gml:exterior>{leftover_part}</{kind}></gml:featureMember>"


def municipality():
    p, q = on_frame(271100, 4681100, 10, 10), on_frame(271110, 4681100, 6, 10)
    b = gml("Building", "ABC", p, "<x:beginning>1969-01-01T00:00:00</x:beginning><x:currentUse>1_residential</x:currentUse>")
    n = lambda k: f"<x:numberOfFloorsAboveGround>{k}</x:numberOfFloorsAboveGround>"
    c = (
        gml("P", "ABC_part1", p, n(4))
        + gml("P", "ABC_part2", q, n(1))
        + gml("P", "ABC_part3", q, n(0))
        + gml("P", "FAR_part1", p + 90000, n(2))
    )
    m = io.BytesIO()
    with zipfile.ZipFile(m, "w") as z:
        z.writestr("A.building.gml", b)
        z.writestr("A.buildingpart.gml", c)
    return m.getvalue()


def test_cadastre_floors_use_and_year_without_reference():
    r = cadastre.read(municipality(), BOX_AREA)
    assert [(e["n"], e["usage"], e["year"]) for e in r] == [(4, "dwelling", 1969), (1, "dwelling", 1969)]
    assert r[0]["house"] == r[1]["house"] and "ABC" not in str([e["id"] for e in r])


def test_municipality_in_zone_31_lands_in_the_area():
    """As in Mallorca, which comes in EPSG:25831."""
    p = on_frame(475341, 4401506, 10, 10)
    part = gml("P", "ABC_part1", p, "<x:numberOfFloorsAboveGround>3</x:numberOfFloorsAboveGround>")
    m = io.BytesIO()
    with zipfile.ZipFile(m, "w") as z:
        z.writestr("A.building.gml", gml("Building", "ABC", p, ""))
        # The zone is that of each geometry, whatever the file says of its own rectangle.
        z.writestr(
            "A.buildingpart.gml",
            '<gml:Envelope srsName="urn:ogc:def:crs:EPSG::4258"/>'
            + part.replace("<gml:exterior>", '<gml:Surface srsName="urn:ogc:def:crs:EPSG::25831"><gml:exterior>'),
        )
    expected = sources.to_utm([(2.712109, 39.763120)])[0]  # the same corner, in degrees
    r = cadastre.read(m.getvalue(), Box(*(expected - 500), *(expected + 500)))
    assert len(r) == 1 and np.hypot(*(r[0]["footprint"][0] - expected)) < 2


def test_only_municipalities_touching_the_area_are_downloaded(monkeypatch):
    e = lambda u, a, b: (
        f'<entry><link rel="enclosure" href="{u}" /><georss:polygon>{a} {b} {a} {b + 0.3} {a + 0.3} {b + 0.3} {a} {b}</georss:polygon></entry>'
    )
    requested = []

    def download(url, extension="bin", valid=None, **_):
        requested.append(url)
        if url == cadastre.INDEX_URL:
            return ("<feed>" + e("http://x/33.xml", 42, -6) + e("http://x/02.xml", 38, -2)).encode()
        return (
            (
                "<feed>"
                + e("http://x/Buildings/33/33001-NORTHTOWN/a.zip", 42.0, -5.9)
                + e("http://x/Buildings/33/33002-SOUTHTOWN/b.zip", 42.5, -5.8)
            ).encode()
            if url.endswith("xml")
            else municipality()
        )

    monkeypatch.setattr(sources, "download", download)
    assert len(cadastre.buildings(BOX_AREA)) == 2
    assert requested == [cadastre.INDEX_URL, "https://x/33.xml", "https://x/Buildings/33/33001-NORTHTOWN/a.zip"]


def test_huge_file_is_rejected(monkeypatch):
    monkeypatch.setattr(cadastre, "CAP", 10)
    with pytest.raises(sources.NoData):
        cadastre.read(municipality(), BOX_AREA)


def test_street_party_wall_and_volumes_of_the_same_house():
    street = cKDTree(np.c_[np.arange(0, 200, 4.0), np.full(50, 90.0)])
    a, b, c = buildings.describe(
        [house("a", 1, on_frame(50, 95, 10, 10), 4), house("b", 1, on_frame(60, 95, 8, 10), 1), house("c", 2, on_frame(40, 95, 10, 10))],
        street,
        FLAT_GRID,
        5,
    )
    assert [x["sides"] for x in (a, b, c)] == ["c1lm", "cll4", "cmll"]
    assert a["house"] == b["house"] != c["house"] and a["elevation"] == 100


def test_short_neighbor_splits_the_wall():
    a = buildings.describe([house("a", 1, on_frame(50, 50, 10, 12)), house("b", 2, on_frame(60, 50, 10, 5))], None, FLAT_GRID, 5)[0]
    assert a["sides"] == "lmll"[:2] + "lll" and np.allclose(a["footprint"][2], (60, 55), atol=0.5)


def test_separate_buildings_do_not_share_an_elevation():
    z = np.tile(np.arange(601, dtype="float32")[:, None] * 5, (1, 601))
    a, b = buildings.describe([house("a", 1, on_frame(50, 50, 10, 10)), house("b", 1, on_frame(50, 500, 10, 10))], None, z, 5)
    assert a["house"] != b["house"] and b["elevation"] - a["elevation"] > 400


def test_openstreetmap_only_fills_what_is_missing():
    track = lambda i, p, **t: {"type": "way", "id": i, "geometry": [*p, p[0]], "tags": {"building": "yes", **t}}
    r = buildings.merge_houses(
        [house("a", 1, on_frame(50, 50, 10, 10))],
        [track(1, on_frame(51, 51, 9, 9), building="church"), track(2, on_frame(90, 50, 10, 10), **{"building:levels": "3"})],
        lambda g: np.array(g),
    )
    assert [(c["id"], c["usage"], c["n"]) for c in r] == [("a", "church", 2), ("building-2", "dwelling", 3)]


def test_roof_color():
    photo = np.full((200, 200, 3), 60, "uint8")
    photo[50:62, 50:62] = (180, 90, 70)
    c = [house("a", 1, on_frame(150, 150, 12, 12)), house("b", 2, on_frame(290, 290, 12, 12))]
    buildings.roofs(c, photo, (100, 100))
    assert c[0]["roof"] == "b45a46" and c[1]["roof"] is None


def test_absurd_floor_counts_are_capped():
    p = on_frame(90, 50, 10, 10)
    r = buildings.merge_houses(
        [],
        [{"type": "way", "id": 2, "geometry": [*p, p[0]], "tags": {"building": "yes", "building:levels": "9" * 30}}],
        lambda g: np.array(g),
    )
    assert r[0]["n"] == 60


def test_measured_height_corrects_floors_and_is_ignored_when_unreliable():
    from generator.buildings import measure

    on_frame = lambda x, y, l: np.array([(x, y), (x + l, y), (x + l, y + l), (x, y + l)], float)
    a = np.zeros((40, 40), "float32")
    a[4:10, 4:10] = 19  # Catastro says 2 floors and it measures 19 m
    a[20:26, 4:10] = 7
    houses = [
        {"footprint": on_frame(10, 10, 15), "n": 2, "usage": "dwelling"},
        {"footprint": on_frame(10, 50, 15), "n": 2, "usage": "dwelling"},
        {"footprint": on_frame(60, 60, 15), "n": 3, "usage": "dwelling"},
        {"footprint": on_frame(90, 90, 40), "n": 4, "usage": "dwelling"},
    ]
    assert measure(houses, a, (0, 0)) == 1
    assert (houses[0]["n"], houses[0]["h"]) == (6, 19)
    assert (houses[1]["n"], houses[1]["h"]) == (2, 7)
    assert houses[2]["n"] == 3 and "h" not in houses[2]  # nothing measured: new construction
    assert "h" not in houses[3]  # it goes outside what was downloaded


def test_all_volumes_of_a_house_stretch_equally():
    on_frame = lambda x: np.array([(x, 0), (x + 10, 0), (x + 10, 10), (x, 10)], float)
    houses = [
        {"id": "a", "house": 1, "footprint": on_frame(20), "n": 4, "usage": "dwelling", "year": 1970, "h": 14.0},
        {"id": "b", "house": 1, "footprint": on_frame(30), "n": 1, "usage": "dwelling", "year": 1970, "h": 3.0},
        {"id": "c", "house": 2, "footprint": on_frame(80), "n": 2, "usage": "dwelling", "year": 1970},
    ]
    r = {c["id"]: c for c in describe(houses, None, np.zeros((30, 30), "float32"), 5)}
    assert r["a"]["q"] == r["b"]["q"] and 0.8 <= r["a"]["q"] <= 1.25 and "q" not in r["c"]


def test_bell_tower_rises_where_it_stands_above_the_nave():
    from generator.buildings import measure

    a = np.zeros((30, 30), "float32")
    a[4:12, 4:20] = 9
    a[4:6, 4:6] = 21
    c = {"footprint": np.array([(10, 10), (50, 10), (50, 30), (10, 30)], float), "n": 1, "usage": "church"}
    measure([c], a, (0, 0))
    x, y, w, h = c["tower"]
    assert (x, y, w, h) == (12.5, 12.5, 5.0, 21) and "h" not in c
    a[4:6, 4:6] = 9
    del c["tower"]
    measure([c], a, (0, 0))
    assert "tower" not in c
