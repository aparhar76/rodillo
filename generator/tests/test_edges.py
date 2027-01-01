"""Walls and railings measured with laser: a fake street with each thing at its side."""

import numpy as np
import pytest
from scipy.spatial import cKDTree

from generator import edges as B
from generator.sources import change_crs

LENGTH, MID = 120, 3.0


def centerline():
    return np.c_[np.arange(LENGTH) + 500.0, np.full(LENGTH, 200.0), np.full(LENGTH, 50.0)]


def cloud(*things, terrain=lambda u: 0 * u, noise=0.03, density=9):
    """Ground with 9 points per square meter. `things`: (u0, u1, height(x), points per meter, multiple echoes, green). Right is south."""
    a = np.random.default_rng(4)
    n = LENGTH * 26 * density
    x, u = a.uniform(0, LENGTH, n), a.uniform(-13, 13, n)
    layers = [(x, u, terrain(u), np.full(n, 2), np.zeros(n, bool), np.full(n, -0.12))]
    for u0, u1, high, per_meter, echoes, green in things:
        m = int(LENGTH * per_meter)
        x = a.uniform(0, LENGTH, m)
        layers.append((x, a.uniform(u0, u1, m), np.broadcast_to(high(x, a), m), np.ones(m), a.random(m) < echoes, np.full(m, green)))
    x, u, h, c, e, v = (np.concatenate(k) for k in zip(*layers))
    p = np.c_[x + 500, 200 - u, 50.7 + h + a.normal(0, noise, len(h))]  # the model is 70 cm below the laser: it must not matter
    return {"p": p, "category": c, "echoes": e, "green": v, "kdtree": cKDTree(p[:, :2])}


def commands(l, how_much=0.9):
    """The type that occupies almost the whole side."""
    t, k = np.unique(l["kind"], return_counts=True)
    return str(t[k.argmax()]) if k.max() > how_much * LENGTH else "?"


def test_nothing_is_invented_from_nothing():
    m = B.measure(centerline(), 6, cloud())
    assert commands(m[1], 0.99) == commands(m[-1], 0.99) == ""


def test_solid_parapet_appears_in_place_with_its_height():
    m = B.measure(centerline(), 6, cloud((4.0, 4.3, lambda x, a: 0.8 + 0 * x, 4, 0.05, -0.1)))
    assert commands(m[1]) == B.WALL and commands(m[-1], 0.99) == ""
    inside = m[1]["kind"] == B.WALL
    assert abs(np.median(m[1]["u"][inside]) - 4.15) < 0.2 and abs(np.median(m[1]["high"][inside]) - 0.8) < 0.1


def test_what_lets_the_laser_through_is_metal():
    metal = lambda h: (-3.7, -3.5, lambda x, a: h * np.where(a.random(len(x)) < 0.8, 1, 0.6), 2.5, 0.8, -0.05)
    for h, t in ((0.75, B.GUARDRAIL), (1.15, B.RAILING), (1.8, B.FENCE)):
        assert commands(B.measure(centerline(), 6, cloud(metal(h)))[-1]) == t, h


def test_hillside_is_not_a_wall_but_its_retaining_wall_is():
    slope = lambda u: np.maximum(0, u - 3.8) * 0.8
    stair = lambda u: np.where(u > 4.5, 1.6 + 0.2 * (u - 4.5), 0.0)
    assert not (B.measure(centerline(), 6, cloud(terrain=slope))[1]["kind"] != "").any()
    m = B.measure(centerline(), 6, cloud(terrain=stair))[1]
    assert commands(m) == B.RETAINING and abs(np.median(m["high"][m["kind"] == "c"]) - 1.6) < 0.35


def test_neither_parked_cars_nor_hedges():
    cars = (3.2, 5.0, lambda x, a: np.where(x % 6 < 4.3, 1.45, 0.02), 16, 0.05, -0.1)
    hedge = (-4.6, -3.6, lambda x, a: a.uniform(0.5, 1.3, len(x)), 12, 0.5, 0.35)
    m = B.measure(centerline(), 6, cloud(cars, hedge))
    assert not (m[1]["kind"] != "").any() and not (m[-1]["kind"] != "").any()


def test_overhanging_tree_does_not_break_the_guardrail():
    with_gap = (3.4, 3.6, lambda x, a: np.where((x > 50) & (x < 56), 0.0, 0.75), 4, 0.8, -0.05)
    t = B.measure(centerline(), 6, cloud(with_gap))[1]["kind"]
    assert (t[10:110] == B.GUARDRAIL).all()


def test_sheets_are_named_by_their_top_edge(tmp_path):
    assert B._name("PNOA_2024_XXX_273-4689_H30_NPC01.LAZ") == (273, 4689, 30)
    assert B._name("PNOA-2021-CAT-259-4513-H31-NPC02.LAZ") == (259, 4513, 31)
    assert B.leaves(np.array([[273500.0, 4688500.0]])) == {(273, 4689, 30)}
    assert B.leaves(np.array([[273995.0, 4688500.0]])) == {(273, 4689, 30), (274, 4689, 30)}
    assert B.read(np.array([[273500.0, 4688500.0]]), tmp_path / "no") == (None, [(273, 4689, 30)])
    mallorca = change_crs(np.array([[475500.0, 4401500.0]]), 25831, 25830)
    assert B.read(mallorca, tmp_path / "no") == (None, [(475, 4402, 31)])


def write_sheet(folder, name, p):
    import laspy

    header = laspy.LasHeader(point_format=8, version="1.4")
    header.offsets, header.scales = [*p[0].round(), 0], [0.001] * 3
    l = laspy.LasData(header)
    l.x, l.y, l.z = p[:, 0], p[:, 1], np.full(len(p), 50.0)
    l.red, l.nir = np.full(len(p), 100), np.full(len(p), 300)
    l.write(folder / f"PNOA-2024-XXX-{name}-NPC01.laz")


def test_sheets_of_the_other_zone_do_not_take_away_a_covered_journey(tmp_path):
    turn = np.linspace(0, 2 * np.pi, 300, endpoint=False)
    q = change_crs([[237000.0, 4455000.0]], 25831, 25830) + 200 * np.c_[np.cos(turn), np.sin(turn)]  # just west of Greenwich
    assert len(B.leaves(q)) == 1
    write_sheet(tmp_path, "{}-{}-H30".format(*B.leaves(q).pop()), q)
    in_31 = change_crs(q, 25830, 25831)
    names = np.floor(in_31 / 1000).astype(int) + [0, 1]
    for east, north in np.unique(names, axis=0)[:3]:  # three of the four: more sheets, but less of the journey
        write_sheet(tmp_path, f"{east}-{north}-H31", in_31[(names == [east, north]).all(1)])
    laser, missing = B.read(q, tmp_path)
    assert missing == [] and len(laser["p"]) == len(q)


@pytest.mark.parametrize("name,crs,corner", [("273-4689-H30", 25830, (273000, 4688000)), ("475-4402-H31", 25831, (475000, 4401000))])
def test_sheet_points_come_out_on_the_route_whatever_its_zone(tmp_path, name, crs, corner):
    line = np.array(corner) + np.c_[np.arange(400.0, 601, 3), np.full(67, 500.0)]
    write_sheet(tmp_path, name, np.r_[line + [0, 5], line + [0, 300]])  # beside the road and far from it
    laser, missing = B.read(change_crs(line, crs, 25830), tmp_path)
    assert missing == [] and len(laser["p"]) == len(line)
    assert np.allclose(laser["p"][:, :2], change_crs(line + [0, 5], crs, 25830), rtol=0, atol=0.01) and (laser["p"][:, 2] == 50).all()
    assert np.allclose(laser["green"], 0.5)


def test_ready_to_draw_skips_houses_and_stays_off_the_lane():
    import shapely

    parapet = cloud((3.0, 3.2, lambda x, a: 0.8 + 0 * x, 5, 0.05, -0.1))
    parts, push_away = B.chunks(centerline(), 6, parapet, ground=lambda q: np.full(len(q), 50.3))
    assert [(s, t) for s, t, _ in parts] == [(1, B.WALL)]
    p = parts[0][2]
    assert (p[:, 1] <= 200 - 3.2 + 1e-6).all() and np.allclose(p[:, 2], 50.3, atol=0.05)  # off the roadway and on the model terrain
    assert np.isfinite(push_away[1]).mean() > 0.9 and np.isinf(push_away[-1]).all()
    deep = B.chunks(centerline(), 6, parapet, ground=lambda q: np.full(len(q), 49.2))[0][0][2]
    assert np.allclose(deep[:, 2], 49.2, atol=0.05) and np.allclose(
        deep[:, 2] + deep[:, 3], 50.8, atol=0.15
    )  # the foot drops and the top stays where it was
    house = shapely.STRtree([shapely.box(520, 190, 560, 197.2)])
    gaps = B.chunks(centerline(), 6, parapet, houses=house)[1][1]
    assert np.isinf(gaps[22:58]).all() and np.isfinite(gaps[70:110]).all()


def test_tiny_loose_piece_is_not_drawn():
    short = cloud((4.0, 4.2, lambda x, a: np.where((x > 50) & (x < 59), 0.9, 0.0), 8, 0.05, -0.1))
    assert B.chunks(centerline(), 6, short)[0] == []


def test_ground_is_flat_to_the_foot_of_the_wall_and_rises_behind():
    wall = np.c_[np.arange(20.0, 81), np.full(61, 47.0), np.full(61, 10.0), np.full(61, 1.5)]  # the roadway to the north: on its left
    f, _ = np.mgrid[0:21, 0:21] * 5.0
    z = 10 + np.maximum(0, 55 - f) * 0.4
    r = B.lower_terrain(z, 5, [(1, B.RETAINING, wall)])
    assert (r[9:11, 5:16] <= 10).all()  # y = 45 and 50: next to the wall, on both sides
    assert (r[:9] == z[:9]).all() and (r[11:] == z[11:]).all() and (r[:, :3] == z[:, :3]).all()
    assert (B.lower_terrain(z, 5, [(1, B.WALL, wall)]) == z).all()


def test_track_mapped_on_top_of_the_wall_moves_to_the_other_side():
    x = np.arange(0.0, 201, 5)
    wall = [(1, B.RETAINING, np.c_[np.arange(60.0, 141, 2), np.full(41, 100.0), np.zeros(41), np.ones(41)])]  # the roadway, to the north
    track = np.c_[x, np.full(41, 100.8), np.full(41, 7.0)]
    r = B.push_aside(track, wall)
    y = np.interp(np.arange(65, 136), r[:, 0], r[:, 1])
    assert (y < 97.7).all() and abs(r[0, 1] - 100.8) < 0.01 and abs(r[-1, 1] - 100.8) < 0.01  # the ends stay in place
    assert np.abs(np.diff(r[:, 1])).max() < 0.5 and np.allclose(r[:, 2], 7)
    far = track - [0, 20, 0]
    assert B.push_aside(far, wall) is far
    crossing_line = np.c_[np.full(41, 100.0), x, np.zeros(41)]
    assert B.push_aside(crossing_line, wall) is crossing_line


def test_track_segments_stay_joined_when_pushed_aside():
    wall = [(1, B.RETAINING, np.c_[np.arange(60.0, 141, 2), np.full(41, 100.0), np.zeros(41), np.ones(41)])]
    segment = lambda a, b: np.c_[np.arange(a, b + 1, 5.0), np.full(int((b - a) / 5) + 1, 100.5), np.zeros(int((b - a) / 5) + 1)]
    t = {
        "a": {"p": segment(0, 100), "tunnel": False, "bridge": False, "graph_nodes": (1, 2)},
        "b": {"p": segment(100, 135)[::-1], "tunnel": False, "bridge": False, "graph_nodes": (3, 2)},
    }
    B.push_tracks_aside(t, wall)
    assert np.allclose(t["a"]["p"][-1], t["b"]["p"][-1]) and t["a"]["p"][-1, 1] < 98
