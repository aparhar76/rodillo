import numpy as np
from generator import street

to_points = lambda g: np.array([(e["lon"], e["lat"]) for e in g], float)
business = lambda name, category, x=100.0, y=8.0, confidence=0.9, state="open": {
    "name": name,
    "category": category,
    "lon": x,
    "lat": y,
    "confidence": confidence,
    "state": state,
}


def test_same_place_with_another_name():
    assert street.same_name("Sidrería El Roble", "Restaurante El Roble")
    assert street.same_name("NorteÓptica", "Norteoptica")
    assert not street.same_name("Bar Casa Pepe", "Bar Casa Luis")
    assert not street.same_name("Bar", "Cafetería")


def test_overture_only_adds_what_is_missing_and_faces_the_street():
    centerline = np.stack([np.linspace(0, 200, 101), np.zeros(101)], 1)
    map_view = [{"type": "node", "lon": 90.0, "lat": 8.0, "tags": {"name": "Farmacia Valle", "amenity": "pharmacy"}}]
    r = street.add_up(
        map_view,
        [
            business("Valle", "pharmacy"),
            business("Casa Mino", "spanish_restaurant"),
            business("Casa Mino", "bar", 104),
            business("Bufete", "attorney_or_law_firm"),
            business("Doubtful", "bar", confidence=0.3),
            business("Closed", "bar", state="permanently_closed"),
            business("Far", "bar", y=300.0),
            business("Zapatos", "shoe_store"),
        ],
        to_points,
        centerline,
    )
    assert [e["tags"]["name"] for e in r] == ["Casa Mino", "Zapatos"]
    assert [street.trade(e["tags"]) for e in r] == ["bar", "shoes"]


def test_only_the_requested_segment():
    centerline = np.stack([np.arange(0, 1000, 2.0), np.zeros(500)], 1)
    t = street.segment_of([[100, 200]], centerline, 2.0)
    assert t[0, 0] == 100 and t[-1, 0] == 200 and not len(street.segment_of(None, centerline, 2.0))
    house = lambda x: {"footprint": np.array([(x, 6), (x + 10, 6), (x + 10, 16), (x, 16)], float)}
    assert street.buildings([house(150), house(400)], t) == {0} and street.buildings([house(150)], centerline[:0]) == set()


def test_sign_has_no_suffixes_or_personal_names():
    assert street.clean_name("Vega Mobile | Vega De Arriba") == "Vega Mobile"
    assert street.clean_name("Azul Turquesa Vega De Arriba") == "Azul Turquesa"
    assert street.clean_name("Hotel Ruta de la Plata") == "Hotel Ruta de la Plata"
    assert street.clean_name("Ana Belén Pérez Prueba") == "" and street.clean_name("usuariodered") == "" and street.clean_name(None) == ""


def test_shop_rests_on_its_street_not_at_the_bottom_of_the_slope():
    centerline = np.stack([np.arange(0, 100, 2.0), np.zeros(50)], 1)
    house = lambda n, x, elevation: {
        "house": n,
        "footprint": np.array([(x, 6), (x + 10, 6), (x + 10, 16), (x, 16)], float),
        "sides": "clll",
        "elevation": elevation,
    }
    houses = [house(1, 20, 8.0), house(1, 30, 8.0), house(2, 60, 9.9), house(3, 80, 2.0)]
    street.rest_on_street(houses, {0, 2, 3}, centerline, lambda q: np.full(len(q), 10.0))
    assert [c["elevation"] for c in houses] == [
        10.0,
        10.0,
        9.9,
        2.0,
    ]  # the other volume rises with it; a few centimeters are left alone; eight meters is not a hillside
    street.rest_on_street(houses, {0}, centerline, lambda q: np.full(len(q), 10.0), np.full(len(centerline), 11.0))
    assert abs(houses[0]["elevation"] - 11.13) < 1e-9 and houses[3]["elevation"] == 2.0
    corner = {"house": 9, "footprint": np.array([(20, 5), (32, 5), (32, 25), (20, 25)], float), "sides": "cclc", "elevation": 6.0}
    street.rest_on_street([corner], {0}, centerline, lambda q: np.where(q[:, 1] < 5, 9.0, 6.0))
    assert corner["elevation"] == 9.0  # forms a corner with a descending street: the route's one wins
    raised = {"house": 10, "footprint": np.array([(20, 5), (32, 5), (32, 15), (20, 15)], float), "sides": "clll", "elevation": 12.0}
    street.rest_on_street([raised], {0}, centerline, lambda q: np.full(len(q), 10.0))
    assert raised["elevation"] == 10.0  # the door is not left floating
    ahead = {"house": 11, "footprint": np.array([(20, 5), (32, 5), (32, 12), (20, 12)], float), "sides": "clll", "elevation": 11.0}
    after = {"house": 11, "footprint": np.array([(20, 12), (32, 12), (32, 20), (20, 20)], float), "sides": "lcll", "elevation": 11.0}
    street.rest_on_street([ahead, after], {0, 1}, centerline, lambda q: 10.0 + np.maximum(0, q[:, 1] - 10) * 0.3)
    assert ahead["elevation"] == after["elevation"] == 10.0  # the rear volume faces a slope: the one facing the route wins


def test_name_refines_the_trade():
    g = lambda name, **t: street.trade({"name": name, **t})
    assert g("Sidrería La Fuente", amenity="restaurant") == "cider" and g("Casa Mino", amenity="bar") == "bar"
    assert g("Peluquería de Caballeros Jaime", shop="hairdresser") == "barbershop" and g("Rizos", shop="hairdresser") == "hair"
    assert (
        g("Compramas", shop="supermarket") == "supermarket"
        and g("Pescadería", shop="seafood") == "food"
        and g("Librería Central Sur", shop="gift") == "books"
    )


def test_app_knows_every_trade():
    import re
    from generator.sources import ROOT

    t = (ROOT / "app/src/world/groundFloors.ts").read_text().split("TRADES", 1)[1].split("};", 1)[0]
    assert set(street.TRADES) | {o for v in street.BY_NAME.values() for _, o in v} | {"doorway"} == set(
        re.findall(r"(\w+): \{ category", t)
    )


def test_villages_are_recognized_and_scattered_houses_are_not():
    centerline = np.stack([np.arange(0, 3000, 2.0), np.zeros(1500)], 1)
    house = lambda x, y=8: np.array([(x, y), (x + 12, y), (x + 12, y + 10), (x, y + 10)], float)
    village = [house(x, y) for x in range(1000, 1500, 14) for y in (8, -18) if not 1200 < x < 1250]
    r = street.villages(centerline, [*village, house(300), house(2500)], 2.0)
    assert len(r) == 1 and 960 <= r[0][0] <= 1010 and 1490 <= r[0][1] <= 1540
    assert street.villages(centerline, [], 2.0) == []


def test_every_cadastre_door_goes_to_its_wall():
    house = lambda x: {"footprint": np.array([(x, 6), (x + 10, 6), (x + 10, 16), (x, 16)], float), "sides": "clml"}
    houses = [house(0), house(20)]
    n = street.doorways(
        houses,
        {0, 1},
        [
            {"p": (3, 5.2), "n": "4"},
            {"p": (3.5, 5.0), "n": "4"},
            {"p": (20.1, 6.3), "n": "6"},
            {"p": (5, 17), "n": "8"},
            {"p": (60, 6), "n": "9"},
        ],
    )
    assert (
        n == 2 and [o["n"] for o in houses[0]["doorways"]] == ["4"] and np.allclose(houses[0]["doorways"][0]["p"], (3, 6))
    )  # a party wall has no door
    assert np.allclose(houses[1]["doorways"][0]["p"], (20.9, 6))  # fits entirely on the wall


def test_only_entrance_addresses_count():
    from generator.cadastre import read_doorways
    from generator.sources import Box

    f = lambda where, n, x: (
        f"<gml:featureMember><gml:pos>{x} 50</gml:pos><AD:specification>{where}</AD:specification><AD:designator>\n <AD:LocatorDesignator>\n <AD:designator>{n}</AD:designator>"
    )
    r = read_doorways(
        "".join(
            [f("Entrance", "12", 10), f("Parcel", "14", 20), f("Entrance", "S-N", 30), f("Entrance", "007", 40), f("Entrance", "3", 900)]
        ),
        Box(0, 0, 100, 100),
    )
    assert [(q["n"], q["p"][0]) for q in r] == [("12", 10.0), ("7", 40.0)]


def test_doors_in_zone_31_land_in_the_area():
    from generator.cadastre import read_doorways
    from generator.sources import Box, to_utm

    door = '<gml:featureMember><gml:Point srsName="urn:ogc:def:crs:EPSG::25831"><gml:pos>475341 4401506</gml:pos></gml:Point><AD:specification>Entrance</AD:specification><AD:designator><AD:LocatorDesignator><AD:designator>5</AD:designator>'
    expected = to_utm([(2.712109, 39.763120)])[0]
    r = read_doorways(door, Box(*(expected - 500), *(expected + 500)))
    assert [q["n"] for q in r] == ["5"] and np.hypot(*(r[0]["p"] - expected)) < 1


def test_hotel_door_takes_only_its_own_number():
    hotel, bar = {"p": [10.0, 5.0], "w": 3.0, "g": "doorway"}, {"p": [2.0, 5.0], "w": 3.0, "g": "bar"}
    r = street.number_([hotel, bar], [{"p": [12.0, 5.0], "n": "6"}, {"p": [3.0, 5.0], "n": "8"}])
    assert r == [{**hotel, "n": "6"}, bar, {"p": [3.0, 5.0], "w": 1.5, "g": "doorway", "n": "8"}] and "n" not in hotel
