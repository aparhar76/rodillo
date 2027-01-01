import json

import numpy as np
import pytest

from generator import container, package
from generator.sources import Box
from generator.targets import split
from generator.profile import edge_elevations, trainer_slope, profile
from generator.road_trace import adjust
from .test_road_trace import TEST_TO_METERS, ride, track

X0, Y0 = 271000, 4681000


def made_up_route(watts=True, exceptions=None):
    """2.4 km straight east in a 3 x 3 km area, and 400 m back."""
    street_net = [
        track(7, [1, 2], [(200, 1500), (2900, 1500)]),
        track(8, [3, 4], [(1000, 1700), (1600, 1700)], highway="residential"),
        {
            **track(9, [5, 6, 7, 8, 5], [(1210, 1530), (1222, 1530), (1222, 1542), (1210, 1542), (1210, 1530)]),
            "tags": {"building": "yes", "building:levels": "3"},
        },
        {
            **track(10, [15, 16, 17, 18, 15], [(1310, 1560), (1322, 1560), (1322, 1572), (1310, 1572), (1310, 1560)]),
            "tags": {"building": "yes"},
        },
        {**track(11, [20, 21], [(100, 1400), (2900, 1400)]), "tags": {"railway": "rail"}},
        {"type": "node", "id": 30, "lon": 1500, "lat": 1600, "tags": {"place": "village", "name": "Riverside"}},
    ]
    s = ride([(300, 1500), (2700, 1500), (2300, 1500)], 2)
    s.date, s.watts = "2026-01-01", (np.where(s.d < 1400, 120.0, 200.0) if watts else None)
    t = adjust(s, street_net, TEST_TO_METERS)
    x = np.arange(601) * 5.0
    z = np.tile(200 + x / 50, (601, 1)).astype("float32")
    c = edge_elevations(z, 5.0, t)
    y = profile(z, 5.0, t, c)
    n = 3000
    layers = dict(
        z=z,
        cover_grid=np.zeros((1200, 1200), "uint8"),
        photo=np.full((1500, 1500, 3), 90, "uint8"),
        shadow=np.full((600, 600), 255, "uint8"),
        far_photo=np.full((300, 300, 3), 90, "uint8"),
        near=Box(X0, Y0, X0 + n, Y0 + n),
    )
    return package.mount(
        "abc",
        "Test",
        s,
        t,
        c,
        np.c_[t.centerline, y],
        trainer_slope(y),
        np.full(len(y), 6.0),
        split(s) if watts else None,
        street_net,
        TEST_TO_METERS,
        Box(X0, Y0, X0 + n, Y0 + n),
        layers,
        exceptions,
    )


def chunk(p, k):
    import gzip

    return container.read(gzip.decompress(p[f"t/{k}"]))


def objects(p, d, category):
    return [x for k in d["chunks"] for x in json.loads(chunk(p, k)["objects.json"]).get(category, [])]


def test_write_then_read_returns_the_same():
    p = {"a": b"uno", "b/c": bytes(range(256))}
    assert container.read(container.write(p)) == p


def test_changed_byte_or_truncation_is_detected():
    b = container.write({"a": b"x" * 100})
    with pytest.raises(ValueError, match="damaged"):
        container.read(b[:-1] + b"y")
    with pytest.raises(ValueError, match="incomplete"):
        container.read(b[:-20])


def test_segments_cover_the_journey_without_gaps():
    d, _ = made_up_route()
    assert d["segments"][0]["start"] == 0 and abs(d["segments"][-1]["until"] - d["extent"]) < 1
    assert all(a["until"] == b["start"] for a, b in zip(d["segments"], d["segments"][1:]))
    assert [t["watts"] for t in d["segments"]] == [120, 200]


def test_no_segments_or_timings_without_power():
    d, b = made_up_route(watts=False)
    assert d["segments"] is None and "real.f32" not in container.read(b)


def test_timings_add_up_to_the_duration():
    d, b = made_up_route()
    r = np.frombuffer(container.read(b)["real.f32"], "<f4").reshape(-1, 2)
    assert abs(r[-1, 0] - 2800 / 8) < 3 and (np.diff(r[:, 0]) >= 0).all()
    assert abs(r[50, 1] - 120) < 2 and abs(r[230, 1] - 200) < 2


def test_roadway_is_drawn_once_and_clipped_at_the_edges():
    d, b = made_up_route()
    p = container.read(b)
    c = sorted(objects(p, d, "roadways"), key=lambda x: x["s"])
    assert {x["id"] for x in c} == {"edge-0"}
    assert all(a["points"][-1][0] == b["points"][0][0] and a["points"][-1][0] % 500 == 0 for a, b in zip(c, c[1:]))
    assert abs(sum(x["points"][-1][0] - x["points"][0][0] for x in c) - 2000) < 1  # chunks at the edge of the frame are not built


def test_neighbors_share_heights_at_the_edge():
    d, b = made_up_route()
    p = container.read(b)

    def h(k):
        t = chunk(p, k)
        return np.frombuffer(t["heights.u16"], "<u2").reshape(111, 111)[5:-5, 5:-5] / 100 + json.loads(t["objects.json"])["base"]

    assert np.abs(h("2_2")[:, -1] - h("3_2")[:, 0]).max() <= 0.011
    assert np.abs(h("2_2")[-1] - h("2_3")[0]).max() <= 0.011


def test_north_up():
    d, b = made_up_route()
    e = np.frombuffer(container.read(b)["centerline.f32"], "<f4").reshape(-1, 5)
    assert abs(e[100, 2] - 1500) < 1 and e[600, 0] > e[0, 0]
    house = next(x for x in objects(container.read(b), d, "buildings") if x["id"] == "building-9")
    assert max(z for _, z in house["footprint"]) < 1500  # it is north of the road


def test_one_reference_per_pass():
    d, _ = made_up_route()
    assert [r["name"] for r in d["references"]] == ["Riverside"]


def test_nothing_carries_coordinates_or_time_of_day():
    d, b = made_up_route()
    text = b"".join([container.read(b)["route.json"]] + [chunk(container.read(b), k)["objects.json"] for k in d["chunks"]]).decode()
    for bad_value in (str(X0), str(Y0), "lat", "lon", "last_timestamp"):
        assert bad_value not in text
    assert d["ride"]["date"] == "2026-01-01" and "source_color" not in d


def test_exceptions_only_touch_their_own_part():
    d, b = made_up_route()
    d2, b2 = made_up_route(exceptions={"building-9": {"remove": True}})
    a, c = (objects(container.read(x), y, "buildings") for x, y in ((b, d), (b2, d2)))
    assert [x for x in a if x["id"] != "building-9"] == c
    with pytest.raises(package.RouteError, match="Cannot find building-1 in this route"):
        made_up_route(exceptions={"building-1": {"remove": True}})


def test_neighborhood_does_not_override_the_village():
    centerline = np.c_[np.arange(0, 8000, 2.0), np.zeros(4000), np.zeros(4000)]
    n = lambda x, y, kind, **t: {"type": "node", "id": 1, "lon": x, "lat": y, "tags": {"place": kind, **t}}
    r = package.references(
        centerline,
        [
            n(3000, 200, "town", name="Nortia / Norville", **{"name:es": "Fresneda"}),
            n(2900, 30, "hamlet", name="Neighborhood"),
            n(6000, 50, "hamlet", name="Hamlet"),
            n(6500, 300, "hamlet", name="Far"),
        ],
        TEST_TO_METERS,
    )
    assert [x["name"] for x in r] == ["Fresneda", "Hamlet"]


def test_next_to_a_facade_there_is_sidewalk_and_no_guardrail():
    d, b = made_up_route()
    c = [x for x in objects(container.read(b), d, "roadways")]
    left = {round(p[0]): x["left"][i] for x in c for i, p in enumerate(x["points"])}
    assert {left[k] for k in left if 1212 < k < 1220} <= {"3", "0"} and "2" not in "".join(x["left"] + x["right"] for x in c)


def test_cover_is_set_and_replaced(tmp_path):
    from PIL import Image

    _, b = made_up_route()
    f, im = tmp_path / "a.route", tmp_path / "a.png"
    f.write_bytes(b)
    for color in ((200, 0, 0), (0, 200, 0)):
        Image.new("RGB", (160, 100), color).save(im)
        package.set_cover(f, im, 80)
    p = container.read(f.read_bytes())
    r, g, _ = Image.open(__import__("io").BytesIO(p.pop("cover.webp"))).convert("RGB").getpixel((40, 25))
    assert g > 150 > r and p == container.read(b)


def test_gradient_of_a_finished_route_is_renewed_and_nothing_else(tmp_path):
    x = np.arange(0, 2000, 2.0)
    y = np.interp(x, [0, 1000, 1150, 2000], [0, 0, 12, 12])
    c = np.c_[x, y, x, np.full(len(x), 9.0), np.full(len(x), 6.0)].astype("<f4")
    meta = {"id": "abc", "step": 2.0}
    parts = {"route.json": json.dumps(meta).encode(), "centerline.f32": c.tobytes(), "t/0_0": b"chunk"}
    f = tmp_path / "abc.route"
    f.write_bytes(container.write(parts))
    assert package.renew_slope(f)
    p = container.read(f.read_bytes())
    d = np.frombuffer(p["centerline.f32"], "<f4").reshape(-1, 5)
    assert np.allclose(d[:, 3], trainer_slope(y), atol=0.01) and np.array_equal(d[:, [0, 1, 2, 4]], c[:, [0, 1, 2, 4]])
    assert p["t/0_0"] == b"chunk" and p["route.json"] == parts["route.json"]
    for other in ({"id": "testcircuit"}, {"id": "abc", "world": {"kind": "space"}}):
        f.write_bytes(before := container.write({**parts, "route.json": json.dumps({**meta, **other}).encode()}))
        assert not package.renew_slope(f) and f.read_bytes() == before


def test_measured_wall_does_not_cut_the_adjacent_bike_lane():
    from generator.package import outside_crossing

    x = np.arange(0, 60, 1.0)
    wall = np.c_[x, np.where((x > 20) & (x < 40), 4.0, 8.0), np.full(60, 10.0), np.full(60, 1.5)]
    street, bike = (
        ("street", np.c_[x, np.zeros(60), np.full(60, 10.0)], 6.0, False, False, "tertiary"),
        ("bike", np.c_[x, np.full(60, 5.0), np.full(60, 10.0)], 3.0, False, False, "footway"),
    )
    r = outside_crossing(wall, "street", [street, bike])
    assert len(r) == 2 and all((np.abs(t[:, 1] - 5) > 2.2).all() for t in r)
    assert (
        len(outside_crossing(wall, "street", [street])) == 1
        and len(outside_crossing(wall, "street", [street, (*bike[:1], bike[1] + [0, 0, 6], *bike[2:])])) == 1
    )  # another 6 m above does not count


def test_solid_line_spans_are_recorded_in_route_meters():
    from types import SimpleNamespace as N
    from scipy.spatial import cKDTree
    from generator.package import no_overtaking

    x = np.arange(0, 400, 2.0)
    centerline = np.c_[x, np.zeros(200), np.zeros(200)]
    t = N(axis_type=np.where(x < 300, 0, -1), edges=[N(id=7)], extent=398.0)
    swatch = np.select(
        [(x >= 50) & (x < 100), (x >= 100) & (x < 120), (x >= 120) & (x < 160)], [2, 0, 2], 1
    )  # with an unpainted crossing in between
    assert no_overtaking(t, centerline, {"edge-7": (cKDTree(centerline[:, :2]), swatch)}) == [[50.0, 158.0]]
    assert no_overtaking(t, centerline, {}) == []
