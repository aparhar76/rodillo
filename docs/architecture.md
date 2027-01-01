# Architecture

## From a ride to a route

`generator/generator/create.py` runs the whole chain:

1. `ride.py` reads the FIT or GPX, trims the ends and applies cuts and segments, which are remembered next to the route.
2. `sources.py` downloads maps with an on-disk cache in `data/cache/`. If the OpenStreetMap query server does not answer, `extract.py` answers the same queries from regional Geofabrik extracts, split into half-degree squares.
3. `road_trace.py` snaps the ride to the road network, and `profile.py` works out the elevation of every road, bridges and crossings included.
4. `terrain.py`, `asphalt.py`, `edges.py`, `railway.py`, `buildings.py`, `cadastre.py`, `facades.py`, `street.py`, `street_furniture.py` and `species.py` each build a layer.
5. `package.py` cuts everything into 500 m chunks and `container.py` writes the `.route` file.

### Outside Spain

`world.py` takes the place of the Spanish sources when the ride is out of their reach, or with `--world`. The relief comes from Terrain Tiles on AWS (about 30 m in Europe) and what covers the ground from ESA WorldCover (10 m), which also gives a made-up color photo. Houses only have what OpenStreetMap says, and trees follow height and latitude. Near the road, the ground moves to the altitude the ride recorded or, without it, to that of the model evened out along the road (`follow_ride`): the model does not see the shelf a mountain road is cut into. Everything is in the UTM zone of the ride: `Box` carries its `crs`.

### The `.route` file

`ROUTE\n`, the length of the index (uint32, little endian), a JSON index with `[offset, length, crc32]` for each part, and the parts one after another.

| Part | Contents |
|---|---|
| `route.json` | Name, length, segments with watts, villages, frame and list of chunks |
| `centerline.f32` | x, height, z, slope and width every 2 m |
| `real.f32` | Time and watts of the original ride |
| `background` | Low-resolution terrain for the horizon |
| `cover.webp` | Picture for the route list |
| `t/<column>_<row>` | A gzipped chunk, itself a container: heights, land cover, shade, canopy, species, color and `objects.json` |

The format has a version (`VERSION` in `package.py` and in `app/src/route/route.ts`). They must match: change both at once.

### Circuits in space

`route.py space [layout.json]` (`generator/generator/space.py`) turns a hand-drawn layout into a route with no maps: control points, slopes, laps, and what goes on the road. It has no chunks; `route.json` carries `world` instead, and the app draws everything else (`app/src/space/`). A layout can ask for `look: night` (black sky, rainbow in bands) and for bodies such as a giant star or neon signs (`neon.ts`). It refuses a layout whose lap does not close or whose crossings lack headroom.

## The app

| Folder | Role |
|---|---|
| `route/` | Imports, stores and opens routes |
| `world/` | Loads chunks around the rider and builds their meshes in a worker |
| `space/` | Circuits in space: glass road, sky, comet, prizes and shells. `SpaceWorld` answers what `World` answers on Earth |
| `valley/` | Draws: scene, materials, light, cyclist, traffic, sound |
| `trainer/` | FTMS and heart rate over Bluetooth, with a simulated trainer for development |
| `workout/` | Targets, physics, journey, sessions, history and workouts. No screen code |
| `screens/`, `widgets/` | The interface, in plain DOM |
| `metrics/` | Frame rate, heat and battery measurements |
| `i18n/` | Texts in English and Spanish |

Decisions worth knowing:

- **Time comes from the clock, not from frames.** The journey moves with real elapsed time, and what happens in the background does not count.
- **The trainer gets its target every two seconds** even if it has not changed, so another app holding the trainer is noticed and corrected. When the screen closes, the trainer is released.
- **Sessions are written in two alternating copies**, so losing power in the middle of a write never loses the session.
- **Quality adapts to heat.** The thermal state comes from a small native plugin (`CapacitorView.swift`).

## Texts

Every visible text goes through `t('area.key')`. To add a language, add its block to each file in `app/src/i18n/strings/` and to `detect` in `app/src/i18n/index.ts`; a test checks that all languages have the same keys and parameters. Shop signs painted in the scenery are not translated: they are part of the landscape.
