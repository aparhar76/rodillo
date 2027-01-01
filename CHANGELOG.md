# Changelog

What changed for whoever rides or builds with Rodillo, newest first. Everything else is in the [commits](https://github.com/Skeku/rodillo/commits/main).

Rodillo is in **alpha**: there are no numbered releases yet, so entries go by date. Anything may change without notice, including the format of `.route` files. When something here comes from another person, it is credited in the entry and in [docs/credits.md](docs/credits.md).

## 2027-01-01

### Added

- **A website**, [rodillo.cc](https://rodillo.cc), in English and Spanish, with the 3D demo and a step-by-step guide.
- **Routes outside Spain**, with approximate scenery: global terrain, land cover and OpenStreetMap houses instead of aerial photo, laser and land registry. Used by itself far from Spain; for Portugal or the south of France, add `--world`. The app marks them as approximate, and [a guide](docs/add-your-country.md) tells how to add the maps of a country. An idea encouraged by [REZVIVO](https://github.com/thpg/rezvivo); no code of theirs is used.
- `route.py slopes`: recomputes the gradient of routes already created, without downloading anything.
- The app reads how many watts the trainer can hold and never asks for more.
- The elevation of the route when getting ready to ride it, with the percentage of every climb and descent.

### Changed

- Route cards are lower and wider, so more of them fit on the screen.
- New app icon: an R that is also a rider seen from the side. Made with Blender (`app/tools/icon/icon.py`).
- Real gradient is felt sooner: short climbs reach the trainer almost as steep as they are, instead of smoothed over their surroundings. Routes created before need `route.py slopes data/routes/*.route`.
- The four ways to ride fit on one line (Your Ride, Watts, Gradient, Workout) and their explanations are shorter.
- README: it says from the start that this is an alpha, what you need, which maps have to be downloaded by hand and whose work it is built on. It no longer says that cutting the ends of a ride hides where you live, because it does not guarantee it.

### Fixed

- Houses, street doors and laser sheets of the Balearic Islands and the east of Spain, which come in another UTM zone, and the reading of every laser sheet, which failed. By [Nils Czernig](https://github.com/nilzzzzzz) in [#1](https://github.com/Skeku/rodillo/pull/1).

## 2026-12-31

### Added

- `create --reverse`: the same route in the opposite direction.
- The rider has a real body, based on the open [MakeHuman](https://github.com/makehumancommunity/makehuman) mesh (CC0), and changes posture with speed.
- A modern road bike, with disc brakes and a visible drivetrain.
- A way back to the previous block of a workout.

### Changed

- River water flows downstream and narrow rivers follow the ground.
- New light, as if it had just rained.
- `install-ipad.sh` renews the free signature when it has less than 5 days left.

### Fixed

- The data size setting works again.

## 2026-12-30

### Added

- Comet Trail: a circuit that floats in space.

### Changed

- Rock on steep slopes; cleaner sky, haze and rivers.

## 2026-12-29

First public version.

### Changed

- The rear radar beeps only for whoever is about to pass you.
- Bridges cast their shadow.
