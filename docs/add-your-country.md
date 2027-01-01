# Add your country

Outside Spain, Rodillo draws **approximate scenery**: the road is the one you rode, and everything around it comes from maps of the whole world. It is a starting point so that any ride works anywhere. It will not look like the real place until someone adds the maps of that country.

The app marks those routes as "Approximate scenery" and `route.json` carries `"approximate": true`.

## What each map gives

In order of how much it shows on the road:

| Map | What it does | Without it | In Spain it comes from | Code |
|---|---|---|---|---|
| Terrain at 5 m or finer, without trees or buildings | The gradient you feel, banks, hairpins | 30 m terrain, evened out along the road: short ramps disappear | IGN, 5 m | `sources.relief` |
| Aerial photo, 1 m or finer | Color of the ground and the roofs; meadow, woodland and scrub | 10 m land cover with made-up colors | IGN (PNOA) | `sources.orthophoto`, `far_orthophoto` |
| Buildings with floors or height | Houses of the right size and use | OpenStreetMap; floors guessed from the area when it does not say | Land registry and laser | `cadastre.buildings`, `sources.house_heights` |
| Height of the trees | Hedges, lone trees and edges of the woods | Trees spread over the woodland | Laser | `sources.house_heights` with its tree layer |
| Map of forest species | The right trees | A guess from height and latitude | Forest Map (MFE25) | `species.forests` |
| Raw laser points | Walls and guardrails where they are | Placed by rules | IGN | `edges.read` |
| Doorways with their number | Doors where they are | Placed where they fit | Land registry | `cadastre.doorways` |

Terrain alone is already worth it: it is what the trainer makes you feel.

## Before writing code

- **License.** The data has to allow derived works and redistribution, with attribution at most. Non-commercial or "no derivatives" licenses do not fit. Write down the exact credit they ask for.
- **Access.** Best if it can be downloaded by rectangles, with no account or key. Otherwise, a file downloaded by hand into `data/cache/`, as with the laser sheets.
- **Privacy.** Ask for rectangles rounded to kilometers, never for the track (`Box.grid_cells`).

## How it fits in

1. `create.py` decides with `world`: false uses the Spanish sources, true those of `world.py`. Every place where they differ is an `if world` in that file.
2. Write your sources in a module of their own, such as `france.py`, with the same functions and the same shapes as `world.py`: grids with row 0 to the south, in the meters of the `Box` they receive and its `crs`. What you do not have, leave to `world.py`.
3. Choose it in `create.py` from where the ride is. With a second country, that `if` should become a small table of sources: do it as part of the change.
4. Drop `approximate` only when terrain, photo and buildings are all real.
5. Add the credit to `ATTRIBUTION` in your module, to [credits.md](credits.md) and to `screens.attribution` in `app/src/i18n/strings/screens.ts`.

## Check it

- Tests with made-up data and no network, like `generator/tests/test_world.py`.
- A real route: put it in `app/public/routes/`, with its id in `index.json`, and run `npm --prefix app test`. It goes through every chunk of scenery looking for floating roads, jumps and trees on the asphalt.
- Ride it on screen and compare it with photos of the place. Say in the pull request what you could not check.

[#1](https://github.com/Skeku/rodillo/pull/1), which fixed the Balearic Islands, is a good example of a contribution of this kind.
