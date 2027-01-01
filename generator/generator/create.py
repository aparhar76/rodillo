"""From a ride file to a route for the iPad, step by step."""

import hashlib
import json
import re
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

from . import (
    asphalt,
    edges,
    cadastre,
    container,
    buildings,
    species,
    facades,
    railway,
    sources,
    package,
    profile,
    providers,
    terrain,
    world as abroad,
)
from .targets import split
from .ride import read, remove, only, reverse
from .road_trace import adjust

ROUTES = sources.ROOT / "data" / "routes"
NEAR_MARGIN, FAR_MARGIN = 1500, 4000


def zones(s, provider=None, world=False):
    """(where there is detail, all that is seen). `world`: opt-in global approximate scenery."""
    if world:
        crs = abroad.zone(s.lonlat)
        return sources.rectangle_area(s.lonlat, NEAR_MARGIN, crs), sources.rectangle_area(s.lonlat, FAR_MARGIN, crs)
    p = provider or providers.detect_provider(s.lonlat)
    return p.rectangle_area(s.lonlat, NEAR_MARGIN), p.rectangle_area(s.lonlat, FAR_MARGIN)


def cuts(id, new_cuts=None, destination: Path = ROUTES) -> list:
    """The chunks of the ride that do not go into the route. They are saved next to it so that creating it again does not bring them back."""
    f = destination / f"{id}-cuts.json"
    if new_cuts is not None:
        destination.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(new_cuts))
    return json.loads(f.read_text()) if f.exists() else []


def segment(id, is_new=None, destination: Path = ROUTES) -> list | None:
    """The chunk of the ride the route keeps, in meters after the cuts. Also remembered."""
    f = destination / f"{id}-segment.json"
    if is_new is not None:
        destination.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(is_new))
    return json.loads(f.read_text()) if f.exists() else None


def ridden_track(file: Path, trim=300, destination: Path = ROUTES, removal=None, between=None, reversed=False):
    """(id, ride) with the cuts and the segment it has recorded: the one that is drawn and the one looked at for facades."""
    file = Path(file)
    id = hashlib.sha1(file.read_bytes()).hexdigest()[:12]
    s = read(file, trim)
    for a, b in sorted(
        cuts(id, destination=destination) if removal is None else removal, reverse=True
    ):  # from end to start: the meters are those of the whole ride
        s = remove(s, a, b)
    if v := between or segment(id, destination=destination):
        s = only(s, *v)
    if removal is not None:
        cuts(id, removal, destination)
    if between:
        segment(id, between, destination)
    if reversed:  # another route, with its own id: the cuts are still those of the ride as it was ridden
        id, s = hashlib.sha1(f"{id}-reversed".encode()).hexdigest()[:12], reverse(s)
    return id, s


def create(
    file: Path,
    trim=300,
    name="",
    progress=print,
    destination: Path = ROUTES,
    removal=None,
    between=None,
    country: str | None = None,
    reversed: bool = False,
    world: bool = False,
) -> dict:
    file = Path(file)
    progress("Reading the ride")
    id, s = ridden_track(file, trim, destination, removal, between, reversed)
    segments = split(s) if s.watts is not None else None
    if world:
        provider = None
        near, frame = zones(s, world=True)
        active_crs = near.crs
        o = np.array([frame.x0, frame.y0])
        to_meters = lambda g: sources.to_utm([(q["lon"], q["lat"]) for q in g], active_crs) - o
        progress("World mode (opt-in approximate scenery)")
    else:
        provider = providers.detect_provider(s.lonlat, country=country)
        active_crs = provider.crs_epsg
        progress(f"Country provider: {provider.name} ({provider.code}, EPSG:{provider.crs_epsg})")
        near, frame = zones(s, provider=provider, world=False)
        o = np.array([frame.x0, frame.y0])
        to_meters = lambda g: provider.to_projected([(q["lon"], q["lat"]) for q in g]) - o

    progress("Road map")
    osm_elements = sources.osm(near, lambda i, n: progress(f"Road map, {i + 1} of {n}"), crs_epsg=active_crs)
    gaps: list[int] = []
    details = sources.osm(
        near,
        lambda i, n: progress(f"Street lamps, road signs and poles, {i + 1} of {n}"),
        sources.DETAIL_FILTERS,
        gaps,
        crs_epsg=active_crs,
    )
    squares = sources.osm(
        near,
        lambda i, n: progress(f"Squares, {i + 1} of {n}"),
        sources.SQUARE_FILTERS,
        [],
        crs_epsg=active_crs,
    )  # if it does not respond, the grass stays
    progress("Fitting the journey to the road")
    t = adjust(s, osm_elements, to_meters)
    if world:
        t.notices.append(abroad.NOTICE)
    if gaps:
        t.notices.append(
            f"Street lamps, road signs and poles are missing in {len(gaps)} areas: OpenStreetMap did not respond. Create the route again later"
        )
    progress("Relief")
    if world:
        p = sources.to_utm(s.lonlat, active_crs) - o
        on = t.axis_type[cKDTree(t.centerline).query(p)[1]]
        solid = np.array([k < 0 or not (t.edges[k].bridge or t.edges[k].tunnel) for k in on])
        z = abroad.follow_ride(abroad.relief(frame, package.Z_STEP), package.Z_STEP, p, s.alt, solid)
        if s.alt is None:
            t.notices.append("The ride has no altitude: its gradient comes from a 30 m terrain model and is less accurate")
    else:
        z = provider.relief(frame, package.Z_STEP, progress=progress)
    cars = [a for a in t.others if a.kind.removesuffix("_link") in package.CAR_HIGHWAYS]
    elevations = profile.edge_elevations(z, package.Z_STEP, t, cars)
    y = profile.profile(z, package.Z_STEP, t, elevations)
    centerline3d = np.c_[t.centerline, y]
    width = np.array([t.edges[k].width if k >= 0 else 3.0 for k in t.axis_type])
    width = ndi.uniform_filter1d(width.astype(float), 21, mode="nearest")
    ground = [(a.points[::4], elevations[a.id][::4], a.width) for a in t.edges if not (a.bridge or a.tunnel)]
    ground += [(centerline3d[i:j, :2], y[i:j], 3.0) for i, j in package.runs_of(t.axis_type < 0)]
    # First the other streets and on top, taking precedence, the ridden ones.
    streets = []
    profile.lay_down(terrain.settle(z, package.Z_STEP, ground), package.Z_STEP, cars, elevations)
    for a in cars:
        if not (a.bridge or a.tunnel):
            p = package.resample_line(np.c_[a.points, elevations[a.id]], 4)
            streets.append((p[:, :2], p[:, 2], a.width))
    rail_lines = railway.trace_tracks(osm_elements, to_meters, z, package.Z_STEP)
    rails = [
        (p[:, :2], p[:, 2], 9.0)
        for v in rail_lines.values()
        if not (v["tunnel"] or v["bridge"])
        for p in [package.resample_line(v["p"], 3)]
    ]
    streets_only, streets = streets, streets + rails  # the railway also has its graded bed
    z0 = z
    z = without_route = terrain.settle(z, package.Z_STEP, streets, safety_margin=2.0, fade=9.0)
    z = terrain.embankment(terrain.settle(z, package.Z_STEP, ground), package.Z_STEP, streets, ground)
    z = terrain.clear_up(z, package.Z_STEP, ground)

    progress("Houses" if world else ("Cadastral buildings" if provider.code != "es" else "Catastro houses"))
    try:
        portions = [] if world else provider.buildings(near, lambda n: progress(f"Buildings, {n}"))
    except sources.NoData as e:
        portions = []
        t.notices.append(f"{e}. Houses come from OpenStreetMap only")
    houses = buildings.merge_houses([{**p, "footprint": p["footprint"] - o} for p in portions], osm_elements, to_meters)

    try:
        progress("Building heights")
        if not world:
            buildings.measure(houses, provider.house_heights(near, kind="buildings"), (near.x0 - frame.x0, near.y0 - frame.y0))
    except sources.NoData as e:
        t.notices.append(f"{e}. Heights come from the building floor counts")

    z = terrain.flatten(z, package.Z_STEP, ground + streets, [c["footprint"] for c in houses])
    dense_lines = [
        (q[:, :2], q[:, 2], w) for p, c, w in ground + streets_only if len(p) > 1 for q in [package.resample_line(np.c_[p, c], 2)]
    ]
    z = terrain.cutting(z, package.Z_STEP, rails, dense_lines, before=without_route)

    water = package.water_sheet(
        [*osm_elements, *(e for e in details if e["type"] == "relation")],
        to_meters,
        z,
        (near.x0 - frame.x0, near.y0 - frame.y0, near.x1 - frame.x0, near.y1 - frame.y0),
    )
    z = asphalt.carve_riverbed(z, package.Z_STEP, water, roads=[(a.points, a.width) for a in t.edges if not (a.bridge or a.tunnel)])
    sup = package.road_surface(t, elevations, centerline3d)
    z = asphalt.sink(z, package.Z_STEP, sup)
    if not np.isfinite(z).all():
        raise package.RouteError("The relief came out with holes: the route was not saved")
    bridge_decks = [
        (package.resample_line(np.c_[a.points, elevations[a.id]], 2), a.width + 2.6) for a in t.edges if a.bridge and len(a.points) > 1
    ]
    if bridge_decks:  # the terrain model takes the bridge itself for ground, or pokes through it
        z = asphalt.sink(
            z, package.Z_STEP, asphalt.Surface([(p[:, :2], p[:, 2], w) for p, w in bridge_decks], ridden=len(bridge_decks)), 0.6
        )

    if world:
        progress("Land cover map")
        cover_grid, photo_half = abroad.ground(near, package.COVER_STEP)
    else:
        progress("Orthophoto")
        photo = provider.orthophoto(near, progress=progress)
        buildings.roofs(houses, photo, (near.x0 - frame.x0, near.y0 - frame.y0))
        if provider.code == "es":
            facades.apply_to(houses)
        li = provider.lidar_classification(near, progress=progress)
        if li is not None:
            progress("LiDAR map")
        progress("Meadows and woodland")
        cover_grid = terrain.land_cover(photo, li, package.COVER_STEP)
        photo_half = photo.reshape(photo.shape[0] // 2, 2, photo.shape[1] // 2, 2, 3).mean((1, 3)).astype("uint8")
        del li, photo
    local = lambda p: np.asarray(p) - (near.x0 - frame.x0, near.y0 - frame.y0)
    polylines = [(local(a.points), a.width) for a in t.edges + t.others if not a.tunnel] + [
        (local(centerline3d[i:j, :2]), 3.0) for i, j in package.runs_of(t.axis_type < 0)
    ]
    way = [e for e in osm_elements if e["type"] == "way" and len(e.get("geometry", [])) > 1]
    tracks_list = [
        (local(to_meters(e["geometry"])), 3) for e in way if "railway" in e.get("tags", {}) and e["tags"].get("tunnel", "no") == "no"
    ]
    plants = [local(c["footprint"]) for c in houses]
    cover_grid = terrain.traffic_islands(
        terrain.mark_up(cover_grid, package.COVER_STEP, polylines, tracks_list, plants), package.COVER_STEP, [local(p) for p in sup.islands]
    )

    combined = [*osm_elements, *details]
    green_areas = [
        local(to_meters(e["geometry"]))
        for e in combined
        if e["type"] == "way"
        and len(e.get("geometry", [])) > 3
        and (e.get("tags", {}).get("leisure") in ("garden", "park") or e.get("tags", {}).get("landuse") == "grass")
    ]
    cover_grid = terrain.pave(
        cover_grid, package.COVER_STEP, [local(p) for p in terrain.paved_areas([*combined, *squares], to_meters)], green_areas
    )
    cover_grid = terrain.wet(
        cover_grid,
        package.COVER_STEP,
        [local(p) for p in water.shorelines()],
        [
            local(q)
            for e in way
            if e.get("tags", {}).get("waterway") == "river" and e["tags"].get("tunnel", "no") == "no"
            for q in [to_meters(e["geometry"])]
        ],
        [local(p) for p in water.islets()],
    )
    if world:
        f, k = (round((a - b) / package.Z_STEP) for a, b in ((near.y0, frame.y0), (near.x0, frame.x0)))
        z = abroad.calm_slopes(z, package.Z_STEP, cover_grid, package.COVER_STEP, (f, k))
    progress("Tree cover height")
    canopy = None
    try:
        if not world:
            v = provider.house_heights(near, kind="canopy")
            v[(cover_grid == terrain.ROADWAY) | (cover_grid == terrain.WATER)] = 0
            canopy = np.clip(np.round(v.reshape(v.shape[0] // 2, 2, v.shape[1] // 2, 2).max((1, 3)) * 4), 0, 255).astype("uint8")
    except sources.NoData as e:
        t.notices.append(f"{e}. Trees are colored from the photo")

    progress("Forest species")
    forest = None
    try:
        if world:
            f, k = (round((a - b) / package.Z_STEP) for a, b in ((near.y0, frame.y0), (near.x0, frame.x0)))
            high = z0[f : f + round(near.high / package.Z_STEP), k : k + round(near.width / package.Z_STEP)]
            forest = abroad.forests(high[::2, ::2], float(s.lonlat[:, 1].mean()))
        else:
            forest = provider.forests(near)
    except sources.NoData as e:
        t.notices.append(f"{e}. Meanwhile, forests use the usual species of a mountain area")

    progress("Walls and railings")
    own_routes = [a.points for a in t.edges if not a.tunnel]
    laser, remaining_count = (
        provider.edges(
            np.concatenate([package.resample_line(q, 3) for q in own_routes]) + o,
            progress=lambda i, n: progress(f"Walls and railings, {i + 1} of {n}"),
        )
        if own_routes and not world
        else (None, [])
    )
    if laser is not None:
        laser = edges.move(laser, o)
        measurements = []
        for a in t.edges:
            if (
                not (a.bridge or a.tunnel)
                and a.width >= 3.8
                and (m := edges.chunks(package.resample_line(np.c_[a.points, elevations[a.id]], 1), a.width, laser, sup))
            ):
                z = edges.lower_terrain(z, package.Z_STEP, m[0])
                measurements += m[0]
        edges.push_tracks_aside(rail_lines, measurements)
    if remaining_count:
        t.notices.append(
            f"Walls and railings not measured in {len(remaining_count)} km²: laser sheets are missing. Download them from {edges.PAGE_URL} and put them in {edges.FOLDER.relative_to(sources.ROOT)}: "
            + ", ".join(f"{a}-{b}-H{zone}" for a, b, zone in remaining_count)
        )

    progress("Mountain shadows")
    k = package.Z_STEP
    f0, c0 = round((near.y0 - frame.y0) / k), round((near.x0 - frame.x0) / k)
    nf, nc = round(near.high / k), round(near.width / k)
    canopies = np.zeros(z.shape, "float32")
    canopies[f0 : f0 + nf, c0 : c0 + nc] = (
        (cover_grid.reshape(nf, 2, nc, 2) == terrain.WOODLAND).mean((1, 3)) * 7 if canopy is None else canopy / 4 * 0.75
    )
    light = terrain.shadow(z, k, canopies)[f0 : f0 + nf, c0 : c0 + nc]

    fc = destination / f"{id}-streets.json"
    progress("Bars and shops")
    try:
        businesses = sources.businesses(near, crs_epsg=active_crs)
    except sources.NoData as e:
        businesses = []
        t.notices.append(f"{e}. Villages only show the businesses from OpenStreetMap")
    progress("Doorways")
    try:
        house_doors = [{**q, "p": (q["p"][0] - o[0], q["p"][1] - o[1])} for q in ([] if world else provider.doorways(near))]
    except sources.NoData as e:
        house_doors = []
        t.notices.append(f"{e}. Doorways have no number and are placed where they fit")
    streets = {"ranges": json.loads(fc.read_text()) if fc.exists() else None, "businesses": businesses, "doorways": house_doors}
    progress("Assembling the route")
    destination.mkdir(parents=True, exist_ok=True)
    fx = destination / f"{id}-exceptions.json"
    data, b = package.mount(
        id,
        name or _name(file, s) + (" (reversed)" if reversed else ""),
        s,
        t,
        elevations,
        centerline3d,
        profile.trainer_slope(y),
        width,
        segments,
        osm_elements,
        to_meters,
        frame,
        dict(
            z=z,
            z0=z0,
            cover_grid=cover_grid,
            photo=photo_half,
            shadow=light,
            canopy=canopy,
            forest=forest,
            laser=laser,
            far_photo=abroad.far_photo(frame) if world else provider.far_orthophoto(frame, progress=progress),
            near=near,
            streets=streets,
            **(
                {"attribution": abroad.ATTRIBUTION, "approximate": True}
                if world
                else {"attribution": provider.attribution}
            ),
        ),
        json.loads(fx.read_text()) if fx.exists() else None,
        houses,
        sup,
        details,
        water,
        rail_lines,
    )
    old_one = destination / f"{id}.route"
    if old_one.exists() and (cover_image := container.read(old_one.read_bytes()).get("cover.webp")):
        b = container.write({**container.read(b), "cover.webp": cover_image})
    (destination / f"{id}.part").write_bytes(b)
    (destination / f"{id}.part").rename(destination / f"{id}.route")
    notices = s.notices + t.notices
    on_road_pct = 100 * float((t.axis_type >= 0).mean())
    preview_image(data, centerline3d, photo_half, near, frame).save(destination / f"{id}-preview.webp", quality=88)
    (destination / f"{id}-report.md").write_text(report(data, on_road_pct, len(b), notices, s))
    progress("Done")
    return {
        "data": data,
        "file_name": destination / f"{id}.route",
        "notices": notices,
        "on_road_pct": on_road_pct,
        "mb": len(b) / 1e6,
        "centerline": centerline3d,
        "road_trace": t,
        "ride": s,
        "elevations": elevations,
        "z": z,
    }


def _name(file, s):
    n = re.sub(r"^\d{4}-\d\d-\d\d[-_ ]*", "", file.stem).replace("-", " ").replace("_", " ").strip()
    return (n[:1].upper() + n[1:]) or f"Ride on {s.date}"


def report(d, on_road_pct, size, notices, s):
    km = lambda m: f"{m / 1000:.1f}".replace(".", ",")
    l = [
        f"# {d['name']}",
        "",
        f"- Distance: {km(d['extent'])} km",
        f"- Elevation gain: {d['climbGain']} m",
        f"- On mapped roads: {on_road_pct:.0f} %",
        f"- Real time without stops: {s.t[-1] / 60:.0f} min",
        f"- Size: {size / 1e6:.0f} MB, {len(d['chunks'])} chunks",
        "",
        "## ERG segments",
        "",
    ]
    l += (
        [f"- From km {km(t['start'])} at {km(t['until'])}: {t['watts']} W" for t in d["segments"]]
        if d["segments"]
        else ["No measured power."]
    )
    l += ["", "## Notices", ""] + ([f"- {a}" for a in notices] or ["None."])
    l += ["", "## Villages", ""] + [f"- Km {km(r['m'])}: {r['name']}" for r in d["references"] if r["kind"] == "village"]
    return "\n".join(l) + "\n"


def preview_image(d, centerline3d, photo_half, near, frame):
    from PIL import Image, ImageDraw

    esc = 1400 / photo_half.shape[1]
    im = Image.fromarray(photo_half[::-1]).resize((1400, round(photo_half.shape[0] * esc)))
    q = esc / 2
    p = np.c_[(centerline3d[:, 0] - (near.x0 - frame.x0)) * q, im.height - (centerline3d[:, 1] - (near.y0 - frame.y0)) * q]
    dib = ImageDraw.Draw(im)
    dib.line([tuple(v) for v in p[::4]], fill=(20, 24, 26), width=8, joint="curve")
    dib.line([tuple(v) for v in p[::4]], fill=(222, 240, 110), width=4, joint="curve")
    sheet = Image.new("RGB", (1400, im.height + 260), (18, 24, 26))
    sheet.paste(im, (0, 0))
    dib, y = ImageDraw.Draw(sheet), centerline3d[:, 2]
    x = np.linspace(20, 1380, len(y))
    h = im.height + 240 - (y - y.min()) / max(np.ptp(y), 1) * 100
    if d["segments"]:
        for t in d["segments"]:
            a, b = (20 + 1360 * t[k] / d["extent"] for k in ("start", "until"))
            dib.rectangle([a, im.height + 120 - t["watts"] * 0.35, b - 1, im.height + 120], fill=(110, 140, 90))
    dib.line(list(zip(x[::8], h[::8])), fill=(222, 240, 110), width=3)
    return sheet
