import json

import numpy as np
import pytest

from generator import container, space

COMET = json.loads((space.LAYOUTS / "comet.json").read_text())


def opened(b):
    p = container.read(b)
    return json.loads(p["route.json"]), np.frombuffer(p["centerline.f32"], "<f4").reshape(-1, 5)


def test_the_lap_closes_and_repeats():
    r, e = opened(space.build(COMET))
    n = (len(e) - 1) // COMET["laps"]
    assert np.allclose(e[0], e[n]) and np.allclose(e[: n + 1], e[-n - 1 :])
    assert abs(r["world"]["lap"] * COMET["laps"] - r["extent"]) < 0.2
    d = np.hypot(*np.diff(e[:, [0, 2]], axis=0).T)
    assert abs(d - r["step"]).max() < 0.05  # the seam between laps included


def test_slopes_are_the_written_ones_and_a_trainer_can_follow_them():
    _, e = opened(space.build(COMET))
    assert e[:, 3].max() == pytest.approx(5.5, abs=0.2) and -9 < e[:, 3].min() < -7
    assert abs(np.diff(e[:, 3])).max() < 1.2
    drawn = np.gradient(e[:, 1], space.STEP) * 100
    assert abs(drawn[5:-5] - e[5:-5, 3]).max() < 0.6


def test_everything_stays_inside_the_frame():
    r, e = opened(space.build(COMET))
    assert e[:, 0].min() > 300 and e[:, 2].min() > 300
    assert e[:, 0].max() < r["frame"]["width"] - 300 and e[:, 2].max() < r["frame"]["high"] - 300


def test_a_crossing_with_no_headroom_is_refused():
    eight = [{"p": [0, 0], "slope": None}, [100, 80], [200, 0], [100, -80], [0, 0.5], [-100, 80], [-200, 0], [-100, -80]]
    with pytest.raises(space.LayoutError, match="cross"):
        space.build({"id": "x", "name": "x", "width": 8, "points": eight})
    with pytest.raises(space.LayoutError, match="null"):
        space.build({"id": "x", "name": "x", "width": 8, "points": [{"p": [0, 0], "slope": 2}, [300, 0], [150, 200]]})


def test_the_cover_survives_creating_it_again(tmp_path):
    f = space.create(space.LAYOUTS / "comet.json", tmp_path)
    f.write_bytes(container.write({**container.read(f.read_bytes()), "cover.webp": b"photo"}))
    assert container.read(space.create(space.LAYOUTS / "comet.json", tmp_path).read_bytes())["cover.webp"] == b"photo"


def test_look_and_signs_reach_the_app_only_when_written():
    r, _ = opened(space.build(COMET))
    assert "look" not in r["world"] and "figure" not in r["world"]["bodies"][0]
    sign = {"kind": "neon", "figure": "bike", "p": [0, 200], "height": 120, "r": 14}
    r, _ = opened(space.build({**COMET, "look": "night", "bodies": [sign]}))
    assert r["world"]["look"] == "night" and r["world"]["bodies"][0]["figure"] == "bike"


@pytest.mark.parametrize("wrong", [{"laps": 1}, {"bodies": [{"kind": "planet", "p": [0, 0], "height": 9, "r": 5}]}, {"bodies": [{"kind": "star", "p": [0, 0], "r": 5}]}])
def test_a_layout_the_app_could_not_draw_is_refused(wrong):
    with pytest.raises(space.LayoutError):
        space.build({**COMET, **wrong})
