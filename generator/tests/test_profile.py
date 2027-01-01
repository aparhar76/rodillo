import numpy as np
import pytest

from generator.profile import edge_elevations, sample_grid, trainer_slope, profile, climb
from generator.road_trace import adjust
from .test_road_trace import TEST_TO_METERS, ride, track


def flat_ground(high=60, width=700, base=100.0):
    return np.full((high, width), base, "float32")


def mount(z, points, street_net, noise=2):
    t = adjust(ride(points, noise), street_net, TEST_TO_METERS)
    c = edge_elevations(z, 5.0, t)
    return t, c, profile(z, 5.0, t, c)


def test_outbound_and_return_share_the_same_elevation():
    x = np.arange(700) * 5.0
    z = np.tile(100 + 8 * np.sin(x / 150) + np.random.default_rng(2).normal(0, 0.5, 700), (60, 1)).astype("float32")
    street_net = [track(1, [1, 2], [(0, 100), (1500, 100)]), track(2, [2, 3], [(1500, 100), (3000, 100)])]
    t, _, y = mount(z, [(50, 100), (2500, 100), (50, 100)], street_net)
    m = len(y) // 2
    outbound, lap = t.centerline[:m], t.centerline[m:]
    y_return = np.interp(outbound[:, 0], lap[::-1, 0], y[m:][::-1])
    inside = (outbound[:, 0] > 100) & (outbound[:, 0] < 2400)
    assert np.abs(y[:m] - y_return)[inside].max() < 0.05


@pytest.mark.parametrize("tag_name,dip", [("bridge", -15), ("tunnel", 40)])
def test_bridge_and_tunnel_run_straight(tag_name, dip):
    z = flat_ground()
    z[:, 200:220] += dip  # from x = 1000 to 1100
    street_net = [
        track(1, [1, 2], [(0, 100), (980, 100)]),
        track(2, [2, 3], [(980, 100), (1120, 100)], **{tag_name: "yes"}),
        track(3, [3, 4], [(1120, 100), (3000, 100)]),
    ]
    _, _, y = mount(z, [(50, 100), (2900, 100)], street_net)
    assert np.abs(y - 100).max() < 0.2


def test_relief_ripples_do_not_reach_the_trainer():
    x = np.arange(0, 3000, 2.0)
    y = 100 + 0.5 * np.sin(2 * np.pi * x / 60)
    assert np.abs(np.gradient(y, 2.0) * 100).max() > 3
    assert np.abs(trainer_slope(y)).max() < 0.3


def test_six_percent_ramp_is_felt():
    x = np.arange(0, 2500, 2.0)
    p = trainer_slope(np.interp(x, [0, 1000, 1500, 2500], [0, 0, 30, 30]))
    assert 5.8 < p[625] < 6.1


def test_cap_and_maximum_change():
    x = np.arange(0, 3000, 2.0)
    p = trainer_slope(np.interp(x, [0, 1000, 2000, 3000], [0, 0, 250, 250]))
    assert p.max() <= 16 and np.abs(p[5:] - p[:-5]).max() <= 0.8 + 1e-6


def test_short_climb_is_felt_while_it_lasts():
    """150 m at 8 %: smoothed too much, it reached the trainer at half its gradient."""
    x = np.arange(0, 2000, 2.0)
    p = trainer_slope(np.interp(x, [0, 1000, 1150, 2000], [0, 0, 12, 12]))
    assert p.max() > 7.5 and abs(p[450]) < 0.5


def test_climb_ignores_noise():
    x = np.arange(0, 4000, 2.0)
    y = np.interp(x, [0, 2000, 4000], [0, 100, 0]) + 0.3 * np.sin(x / 9)
    assert abs(climb(y) - 100) < 2


def test_grid_sampling_is_bilinear():
    z = np.arange(12, dtype=float).reshape(3, 4)
    assert sample_grid(z, 5.0, np.array([[7.5, 5.0]]))[0] == pytest.approx(5.5)


def test_streets_meet_at_a_junction_without_a_step():
    z = np.tile(100 + np.arange(700) * 5.0 * 0.03, (300, 1)).astype("float32")
    z[21:, :] += 1.5  # a curb in the terrain model, just north of the junction
    street_net = [
        track(1, [1, 2, 3], [(0, 100), (1000, 100), (2000, 100)]),
        track(2, [2, 4], [(1000, 100), (1000, 112)]),
        track(3, [4, 5], [(1000, 112), (1000, 1200)]),
    ]
    street_net[2] = track(3, [6, 5], [(1000, 112.15), (1000, 1200)])
    street_net.append(track(4, [4, 6], [(1000, 112), (1000, 112.15)]))  # centimeter-long edge
    t, c, y = mount(z, [(50, 100), (1000, 100), (1000, 1100)], street_net, 1)
    tips = {}
    for a in t.edges:
        for e, v in zip(a.endpoints, (c[a.id][0], c[a.id][-1])):
            tips.setdefault(e, []).append(v)
    assert all(np.ptp(v) < 1e-6 for v in tips.values())
    assert np.abs(np.gradient(y, 2.0)).max() < 0.06


def test_loose_street_between_bridges_does_not_shoot_into_the_sky():
    from dataclasses import replace
    from generator.road_trace import Edge

    z = flat_ground()
    z[:, 300:] += 60  # the network mean is far from here
    street_net = [track(1, [1, 2], [(0, 100), (3000, 100)])]
    t = adjust(ride([(50, 100), (2900, 100)], 2), street_net, TEST_TO_METERS)
    line = lambda a, b: np.linspace(a, b, 20).astype(float)
    p1 = Edge(900, line((200, 150), (240, 150)), "service", bridge=True, endpoints=(91, 92))
    short = replace(p1, id=901, points=line((240, 150), (248, 150)), bridge=False, endpoints=(92, 93))
    p2 = replace(p1, id=902, points=line((248, 150), (290, 150)), endpoints=(93, 94))
    c = edge_elevations(z, 5.0, t, [p1, short, p2])
    assert max(np.abs(c[i] - 100).max() for i in (900, 901, 902)) < 1


def test_what_passes_under_a_ridden_bridge_stays_five_meters_below():
    from generator.road_trace import Edge

    z = flat_ground(400)
    street_net = [
        track(1, [1, 2], [(0, 1000), (980, 1000)]),
        track(2, [2, 3], [(980, 1000), (1040, 1000)], bridge="yes"),
        track(3, [3, 4], [(1040, 1000), (3000, 1000)]),
    ]
    t = adjust(ride([(50, 1000), (2900, 1000)], 2), street_net, TEST_TO_METERS)
    x = np.full(200, 1010.0)
    auto = Edge(900, np.c_[x, np.linspace(700, 1300, 200)], "motorway", endpoints=(91, 92))
    c = edge_elevations(z, 5.0, t, [auto])
    assert c[900][np.abs(auto.points[:, 1] - 1000).argmin()] < 95
    assert abs(c[900][0] - 100) < 1 and all(np.abs(c[a.id] - 100).max() < 0.2 for a in t.edges)


def test_sloping_alley_follows_the_ground():
    from generator.road_trace import Edge

    y = np.arange(200) * 5.0
    z = np.tile((100 + np.maximum(0, y - 150) * 0.25)[:, None], (1, 700)).astype("float32")
    t = adjust(ride([(50, 100), (2900, 100)], 2), [track(1, [1, 2], [(0, 100), (3000, 100)])], TEST_TO_METERS)
    p = np.c_[np.full(60, 1000.0), np.linspace(100, 220, 60)]
    push_away = lambda kind: np.abs(edge_elevations(z, 5.0, t, [Edge(900, p, kind, endpoints=(91, 92))])[900] - sample_grid(z, 5.0, p))[
        15:-15
    ].max()  # the ends give way on purpose
    assert push_away("pedestrian") < 0.6 * push_away("residential")


def test_alley_does_not_sit_above_the_flattened_ground():
    from generator.profile import lay_down
    from generator.road_trace import Edge

    p = np.c_[np.full(40, 100.0), np.linspace(50, 130, 40)]
    a, b = Edge(1, p, "pedestrian", endpoints=(1, 2)), Edge(2, p, "residential", endpoints=(3, 4))
    elevations = {1: np.full(40, 102.0), 2: np.full(40, 102.0)}
    lay_down(flat_ground(), 5.0, [a, b], elevations)
    assert np.allclose(elevations[1], 100.15) and np.allclose(elevations[2], 102.0)


def test_self_crossing_route_leaves_room_without_a_jump():
    z = flat_ground(400)
    street_net = [
        track(1, [1, 2], [(0, 1000), (985, 1000)]),
        track(2, [2, 3], [(985, 1000), (1015, 1000)], bridge="yes"),
        track(3, [3, 4, 5, 6], [(1015, 1000), (1300, 1000), (1300, 700), (1000, 700)]),
        track(4, [6, 7], [(1000, 700), (1000, 1500)]),
    ]
    t = adjust(ride([(50, 1000), (1300, 1000), (1300, 700), (1000, 700), (1000, 1450)], 2), street_net, TEST_TO_METERS)
    c = edge_elevations(z, 5.0, t)
    y = {}
    for a in t.edges:
        d = np.hypot(*(a.points - [1000, 1000]).T)
        if d.min() < 3:
            y[bool(a.bridge)] = c[a.id][d.argmin()]
    assert y[True] - y[False] > 4.3
    for a in t.edges:
        s = np.r_[0, np.cumsum(np.hypot(*np.diff(a.points, axis=0).T))]
        m = np.arange(0, s[-1], 10)
        if len(m) > 1:
            assert np.abs(np.diff(np.interp(m, s, c[a.id]))).max() < 0.75  # 7.5% at most


def test_route_tunnel_stays_below_even_if_ridden_first():
    z = flat_ground(400)
    street_net = [
        track(1, [1, 2], [(0, 1000), (985, 1000)]),
        track(2, [2, 3], [(985, 1000), (1015, 1000)], tunnel="yes"),
        track(3, [3, 4, 5, 6], [(1015, 1000), (1300, 1000), (1300, 700), (1000, 700)]),
        track(4, [6, 7], [(1000, 700), (1000, 1500)]),
    ]
    t = adjust(ride([(50, 1000), (1300, 1000), (1300, 700), (1000, 700), (1000, 1450)], 2), street_net, TEST_TO_METERS)
    c, y = edge_elevations(z, 5.0, t), {}
    for a in t.edges:
        d = np.hypot(*(a.points - [1000, 1000]).T)
        if d.min() < 3:
            y[bool(a.tunnel)] = c[a.id][d.argmin()]
    assert y[False] - y[True] > 4.3
