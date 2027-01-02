import argparse
from pathlib import Path

from . import circuit, facades, providers, space
from .create import ROUTES, create, zones
from .sources import NoData, estimate
from .package import RouteError, renew_slope, set_cover
from .ride import RideError, read


def segment(v):
    a, b = v.split("-")
    return [float(a), float(b)]


def main():
    p = argparse.ArgumentParser(prog="generator", description="Turns a ride into a 3D route for the iPad")
    s = p.add_subparsers(dest="command", required=True)
    for n in ("estimate", "create"):
        q = s.add_parser(n)
        q.add_argument("file", type=Path)
        q.add_argument("--trim", type=float, default=300)
        q.add_argument("--name", default="")
        q.add_argument("--country", choices=sorted(providers.PROVIDERS), default=None, help="override auto-detected country (ch, es, fr, jp, pt)")
        if n == "create":
            q.add_argument(
                "--remove",
                type=segment,
                action="append",
                help="meters of the ride to leave out of the route, such as 6999-7391: a backtrack. It is remembered",
            )
            q.add_argument(
                "--segment",
                type=segment,
                help="meters of the ride, after the cuts, that the route keeps, such as 19500-47450. It is remembered",
            )
            q.add_argument(
                "--reverse",
                action="store_true",
                help="the same road the other way, as a separate route. Without the watts of the ride, which belong to the other direction",
            )
            q.add_argument(
                "--world",
                action="store_true",
                help="with maps of anywhere, for Portugal or the south of France. Farther away it is used by itself",
            )
    q = s.add_parser("cover")
    q.add_argument("route", type=Path)
    q.add_argument("image", type=Path)
    q = s.add_parser("slopes", help="recomputes the trainer gradient of routes already created, without downloading anything")
    q.add_argument("routes", type=Path, nargs="+")
    q = s.add_parser("facades", help="downloads the facade photos along the route and builds the contact sheets to read")
    q.add_argument("file", type=Path)
    q.add_argument("--trim", type=float, default=300, help="meters at the start and end that are not requested: your home doorway")
    s.add_parser("save-facades", help="adds what was read in data/facade-sheets/pending")
    s.add_parser("circuit", help="creates the test circuit, with known climbs and watts")
    q = s.add_parser("space", help="creates a circuit that floats in space, from a layout drawn by hand")
    q.add_argument("layout", type=Path, nargs="?", default=space.LAYOUTS / "comet.json")
    q.add_argument("--name", default="")
    a = p.parse_args()
    try:
        if a.command == "circuit":
            print(circuit.create(ROUTES))
        elif a.command == "space":
            print(space.create(a.layout, ROUTES, a.name))
        elif a.command == "cover":
            print(f"{a.route}: cover of {set_cover(a.route, a.image) / 1000:.0f} KB")
        elif a.command == "slopes":
            for f in a.routes:
                print(f"{f}: {'done' if renew_slope(f) else 'left as it was: its gradient is drawn by hand'}")
        elif a.command == "facades":
            facades.ensure_clear()
            r = facades.near_route(a.file, a.trim)
            print(f"{len(r)} houses, skipping the first and last {a.trim:.0f} m. Requested from the Catastro one by one")
            ok = facades.download(r, lambda n, total_count: print(f"{n} of {total_count}") if n % 100 == 0 else None)
            print(
                f"{facades.contact_sheets(r)} contact sheets to read in {facades.SHEETS_DIR / 'pending'}"
                + ("" if ok else ". The Catastro has stopped responding: try again later")
            )
        elif a.command == "save-facades":
            print(f"{facades.save_readings()} facades saved. Create the route again to see them")
        elif a.command == "estimate":
            ride = read(a.file, a.trim)
            provider = providers.detect_provider(ride.lonlat, country=a.country)
            c, l = zones(ride, provider)
            e = estimate(c, l)
            print(
                f"[{provider.name}] Area of {c.width / 1000:.0f} x {c.high / 1000:.0f} km: {e['request_count']} requests, about {e['mb']} MB if nothing is downloaded yet"
            )
        else:
            r = create(
                a.file,
                a.trim,
                a.name,
                removal=a.remove,
                between=a.segment,
                country=a.country,
                reversed=a.reverse,
                world=a.world,
            )
            print(f"{r['file_name']}: {r['mb']:.0f} MB, {r['data']['extent'] / 1000:.1f} km, {r['on_road_pct']:.0f} % on the map")
            for v in r["notices"]:
                print(" ", v)
    except (RideError, NoData, RouteError, facades.ReadingError, space.LayoutError) as e:
        raise SystemExit(str(e))


if __name__ == "__main__":
    main()
