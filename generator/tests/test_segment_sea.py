"""Keep one segment of the ride and add the sea."""

import numpy as np
import pytest

from generator import create, package, terrain
from generator.ride import NO_POWER, RideError, Ride, only, reverse


def _ride(n=1001):
    d = np.arange(n) * 10.0
    return Ride("2026-01-01", d / 5, d, np.c_[-3.8 + d * 1e-5, np.full(n, 42.2)], d / 100, 100 + d / 100)


def test_single_segment_starts_at_zero_and_keeps_its_data():
    s = only(_ride(), 2000, 5000)
    assert s.d[0] == 0 and s.t[0] == 0 and s.extent == 3000 and s.t[-1] == 600
    assert s.watts[0] == 120 and s.alt[-1] == 50 and len(s.lonlat) == len(s.d)


@pytest.mark.parametrize("a, b", [(-1, 5000), (5000, 2000), (0, 99999), (0, 500)])
def test_impossible_segment_is_reported(a, b):
    with pytest.raises(RideError):
        only(_ride(), a, b)


def test_segment_is_remembered(tmp_path):
    assert create.segment("x", destination=tmp_path) is None
    create.segment("x", [10, 20], tmp_path)
    assert create.segment("x", destination=tmp_path) == [10, 20]


def test_reversed_ride_starts_where_the_other_ended_and_drops_its_watts():
    a = _ride()
    b = reverse(a)
    assert b.d[0] == 0 and b.t[0] == 0 and b.extent == a.extent
    assert (np.diff(b.d) > 0).all() and (np.diff(b.t) > 0).all()
    assert (b.lonlat[0] == a.lonlat[-1]).all() and b.alt[0] == a.alt[-1]
    assert b.watts is None and b.notices.count(NO_POWER) == 1


def test_reversed_route_is_another_one_and_respects_the_cuts_of_the_ride(tmp_path):
    from .helpers import constant_ride, fit_bytes

    f = tmp_path / "a.fit"
    f.write_bytes(fit_bytes(constant_ride()))
    id, s = create.ridden_track(f, 0, tmp_path, between=[100, 2600])
    other, r = create.ridden_track(f, 0, tmp_path, reversed=True)
    assert other != id and len(other) == 12
    assert abs(r.extent - s.extent) < 1 and (r.lonlat[0] == s.lonlat[-1]).all()
    assert create.ridden_track(f, 0, tmp_path)[0] == id


def _way(points, **tags):
    return {"type": "way", "id": 1, "tags": tags, "geometry": [{"lon": x, "lat": y} for x, y in points]}


TO_METERS = lambda g: np.array([(q["lon"], q["lat"]) for q in g], float)


def test_sea_lies_to_the_right_of_the_coastline():
    # The coast runs west to east with land to the north: the sea is to the south. It leaves the box on both sides.
    z = np.full((201, 201), 5.0, "float32")
    m = package.sea([_way([(-500, 400), (500, 420), (1500, 400)], natural="coastline")], TO_METERS, (0, 0, 1000, 1000))
    assert 390_000 < m.area < 430_000
    l = package.water_sheet([_way([(-500, 400), (500, 420), (1500, 400)], natural="coastline")], TO_METERS, z, (0, 0, 1000, 1000))
    assert not l.blank and l.inside(np.array([[500.0, 100.0], [500.0, 800.0]])).tolist() == [True, False]
    assert np.allclose(l.elevation(np.array([[500.0, 100.0], [20.0, 390.0]])), 0, atol=1e-6)


def test_islet_is_land_and_a_map_without_coast_has_no_sea():
    island = [(400, 200), (500, 200), (500, 300), (400, 300), (400, 200)]  # counterclockwise: land on the left
    coast = [_way([(-10, 600), (1010, 600)][::-1], natural="coastline"), _way(island, natural="coastline")]
    m = package.sea(coast, TO_METERS, (0, 0, 1000, 1000))
    from shapely.geometry import Point

    assert m.contains(Point(500, 800)) and not m.contains(Point(500, 400))  # reversed, the sea is to the north
    m = package.sea(
        [_way([(-10, 600), (1010, 600)], natural="coastline"), _way(island, natural="coastline")], TO_METERS, (0, 0, 1000, 1000)
    )
    assert m.contains(Point(800, 100)) and not m.contains(Point(450, 250))
    assert package.sea([_way([(0, 0), (1, 1)], waterway="river")], TO_METERS, (0, 0, 1000, 1000)).is_empty


def test_islet_is_not_painted_as_water():
    cover_grid = np.full((100, 100), terrain.MEADOW, "uint8")
    r = terrain.wet(
        cover_grid, 1, [np.array([(10, 10), (90, 10), (90, 90), (10, 90)])], dry_areas=[np.array([(40, 40), (60, 40), (60, 60), (40, 60)])]
    )
    assert r[20, 20] == terrain.WATER and r[50, 50] == terrain.MEADOW


def test_river_and_sea_each_keep_their_own_level():
    z = np.full((201, 201), 20.0, "float32")
    river = _way([(100, 990), (100, 700)], waterway="river")
    shore = _way([(90, 990), (110, 990), (110, 700), (90, 700), (90, 990)], natural="water")
    l = package.water_sheet([river, shore, _way([(-10, 400), (1010, 400)], natural="coastline")], TO_METERS, z, (0, 0, 1000, 1000))
    assert l.elevation(np.array([[100.0, 900.0]]))[0] == pytest.approx(20, abs=0.1) and l.elevation(np.array([[700.0, 100.0]]))[
        0
    ] == pytest.approx(0, abs=0.01)


def _estuary(**tags):
    segment = lambda member_role, p: {"type": "way", "role": member_role, "geometry": [{"lon": x, "lat": y} for x, y in p]}
    return {
        "type": "relation",
        "id": 2,
        "tags": {"natural": "water", **tags},
        "members": [
            segment("outer", [(100, 100), (900, 100), (900, 900)]),
            segment("outer", [(900, 900), (100, 900), (100, 100)]),  # the shore, in two chunks
            segment("inner", [(400, 400), (600, 400), (600, 600), (400, 600), (400, 400)]),
        ],
    }


def test_estuary_split_into_pieces_sits_at_sea_level():
    z = np.full((201, 201), 1.5, "float32")  # the terrain model measures the mudflats at low tide
    l = package.water_sheet([_way([(500, 950), (500, 50)], waterway="river"), _estuary(tidal="yes")], TO_METERS, z, (0, 0, 1000, 1000))
    assert l.inside(np.array([[200.0, 200.0], [500.0, 500.0], [950.0, 500.0]])).tolist() == [True, False, False]
    assert np.allclose(l.elevation(np.array([[200.0, 200.0], [500.0, 300.0]])), 0, atol=0.01) and len(l.islets()) == 1


def test_wide_river_in_pieces_is_water_but_a_distant_pond_is_not():
    z = np.full((201, 201), 30.0, "float32")
    l = package.water_sheet([_way([(130, 950), (130, 50)], waterway="river"), _estuary()], TO_METERS, z)
    assert l.inside(np.array([[200.0, 200.0]])).all() and l.elevation(np.array([[200.0, 200.0]]))[0] == pytest.approx(30, abs=0.1)
    assert package.water_sheet([_way([(5000, 950), (5000, 50)], waterway="river"), _estuary()], TO_METERS, z).blank


def test_river_beside_a_street_does_not_flood_it_and_one_passing_under_stays():
    from shapely.geometry import box

    street = box(0, -4, 300, 4)
    extent = np.c_[np.arange(0, 301, 5.0), np.full(61, 7.0)]  # 3 m from the edge, 300 m in a row
    assert package.attached(extent, street).all()
    crossing_line = np.c_[np.full(61, 150.0), np.arange(-150, 151, 5.0)]
    assert not package.attached(crossing_line, street).any()
    assert not package.attached(extent + (0, 20), street).any()
