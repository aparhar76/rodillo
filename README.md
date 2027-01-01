# Rodillo

**Your roads, indoors.** Give it the FIT or GPX file of a ride and it rebuilds that road in 3D from public maps: the hills, the houses, the woods, the sea. Then you ride it on your smart trainer, and the trainer follows the gradient.

An iPad app that works offline, with no account and no subscription. In English and Spanish. More at **[rodillo.cc](https://rodillo.cc)**.

> **Alpha.** This is a personal project, shared so that you can build your own: you generate your routes, install the app yourself and change what you need. It is not a product or a service, there is nothing to buy and it is not on the App Store. It has bugs, it changes often and it comes without support or guarantees. See [what changed](CHANGELOG.md), [its limits](#limits) and [whose work it is built on](#built-on-the-work-of-others).

<img src="docs/media/hero.webp" alt="Six scenes from the app: riding a bridge over an estuary, a village street, a climb, an interval workout, a car overtaking and the drone view" width="100%">

**[See the 3D demo in your browser](https://rodillo.cc/demo/)**: one click, with a simulated trainer. The rider moves on its own, you look around.

[Try it](#try-it-in-two-minutes) · [What you need](#what-you-need) · [Use your own rides](#use-your-own-rides) · [Limits](#limits) · [How it works](#how-it-works) · [Architecture](docs/architecture.md)

## What makes it different

- **The roads are yours.** Not a fantasy island or a fixed catalogue: any road you have a FIT or GPX file for. In mainland Spain and the Balearic Islands the surroundings are detailed; [everywhere else they are approximate](#limits).
- **It repeats your real effort.** If the file has power, ERG mode asks for the watts you held outdoors, stretch by stretch. You can turn it up or down.
- **The place is real too.** Terrain from the national elevation model, buildings from the land registry, shop names where the shops are. With some [optional extra steps](#use-your-own-rides), the real color of the facades and the species of each wood. Facades, individual trees and details are approximations.
- **It is all on your device.** The app makes no network requests. No accounts, no servers, no analytics.

## What you need

- **A smart trainer** with Bluetooth and FTMS control. Tested only with a Wahoo KICKR CORE: others should work, but nobody has checked.
- **An iPad, and a Mac with Xcode** to install the app. With a free Apple account you renew it every 7 days.
- **A ride of yours**, in FIT or GPX, from any country.

There are no races, group rides or catalog of routes. If that is what you are after, [this guide](https://rodillo.cc/open-source-zwift-alternative/) compares other free apps.

## Features

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/climb.webp" alt="Riding a 9 % climb with its blocks at the bottom of the screen" width="100%"><br><b>Real gradient.</b> The trainer gets harder as the road goes up. You see the elevation before you start, and climbs come split into blocks with their percentage.</td>
<td width="50%" valign="top"><img src="docs/media/workout.webp" alt="An interval workout going from 100 to 250 watts" width="100%"><br><b>Workouts on any road.</b> Built in, your own, or imported from <code>.zwo</code>. Intervals go by time, so a hill never cuts one short.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/media/ghost.webp" alt="A translucent rider ahead, nine seconds in front" width="100%"><br><b>Race your ghost.</b> The day you rode it outdoors, your last session or your best one.</td>
<td width="50%" valign="top"><img src="docs/media/traffic.webp" alt="A car overtaking the rider with plenty of room" width="100%"><br><b>Life on the road.</b> Cars that wait and overtake with room, riders who wave, trains on the real tracks and cows in the fields. A rear radar beeps, like the one on your bike.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/media/views.webp" alt="The view changing from behind the rider to first person and drone" width="100%"><br><b>Three cameras.</b> From behind, first person or drone. Change them from AirPods or a Bluetooth page turner, without touching the screen.</td>
<td width="50%" valign="top"><img src="docs/media/setup.webp" alt="The four modes to choose from before starting: Your Ride, Watts, Gradient and Workout" width="100%"><br><b>Four ways to ride.</b> <i>Your Ride</i> repeats your outdoor power, <i>Watts</i> holds a number, <i>Gradient</i> follows the road and <i>Workout</i> runs your intervals. Warm-up and cool-down are optional.</td>
</tr>
</table>

There is more: heart rate straps, power and heart rate zones, session history, FIT export, a sound for your freehub, and graphics that adapt when the iPad gets hot.

## How it works

![An aerial photo with the track drawn on it turns into the 3D road](docs/media/route.webp)

1. **You bring a ride.** A FIT or GPX file from your bike computer or from any site that lets you export it.
2. **The generator rebuilds the road** on your computer, crossing more than half a dozen public sources: elevation, aerial photos, laser scans, the land registry, forest maps and OpenStreetMap. The hills come from the terrain in those maps, not from the heights in your file. The result is one `.route` file, usually of 10 to 40 MB.
3. **The app draws it** with Three.js while you pedal, and talks to the trainer over Bluetooth (FTMS).

The code tries to be readable, comments included, because the point of sharing it is that others can learn from it. Good places to start: [how a route is built](docs/architecture.md#from-a-ride-to-a-route), [how the trainer is controlled](app/src/trainer/trainer.ts) and [how the village streets are drawn](app/src/valley/facade.ts).

## Try it in two minutes

The quickest way is [the web demo](https://rodillo.cc/demo/). To run the whole app on your computer, no trainer, iPad or ride is needed either: there is a demo route and a simulated trainer. You need [Node 24](https://nodejs.org).

```bash
npm --prefix app ci
```

```bash
npm --prefix app run dev -- --port 5200
```

Open `http://localhost:5200`, press **Try the demo route**, open it, turn on **Simulated data**, press **Connect** next to the trainer and start. The demo runs 12 km along the Cantabrian coast, from San Vicente de la Barquera to Comillas.

## Use your own rides

New to this? [The step-by-step guide](https://rodillo.cc/gpx-to-3d-indoor-ride/) starts from how to export the file from Strava, Garmin or Wahoo.

You also need [uv](https://docs.astral.sh/uv/). The first time it downloads a few hundred MB of maps:

```bash
uv run --project generator generator/route.py create data/rides/my-ride.fit --name "My ride"
uv run --project generator generator/route.py create data/rides/my-ride.fit --reverse --name "My ride, the other way"  # optional
```

The `.route` file appears in `data/routes/`. Bring it into the app with the **+** button. Two optional extras: [give the houses their real colors](docs/facades.md), and download the [Forest Map](https://www.miteco.gob.es/es/cartografia-y-sig/ide/descargas/biodiversidad/mfe.html) of your region by hand into `data/cache/mfe/`, so that each wood has its own species. You can also run the generator in the cloud with [Google Colab](docs/colab.md).

**On an iPad** you need a Mac with Xcode. Copy `app/ios/App/local.example.xcconfig` to `local.xcconfig`, fill in its three lines (an identifier for the app, your Apple development team and the UDID of your iPad), and run:

```bash
app/tools/install-ipad.sh
```

It installs the app with every route in `data/routes/`. With a free Apple account the signature lasts 7 days; the script renews it when it has less than 5 left.

## Limits

- The detail comes from Spanish public data (IGN/CNIG, Catastro, MITECO), without houses from the land registry in Navarre and the Basque Country, which keep their own. **Outside Spain, and in the Canary Islands and Melilla, the scenery is approximate**: the road is yours, but terrain is coarser, houses are generic and there is no aerial photo. For Portugal or the south of France, add `--world`; farther away it is used by itself. The app marks those routes. To make a country look like itself, [add its maps](docs/add-your-country.md).
- Tested with one trainer (Wahoo KICKR CORE) and one iPad (iPad Pro 11, M1).
- Walls and guardrails can be read from IGN laser sheets, downloaded by hand into `data/cache/lidar3/`. Without them, they are placed by rules.

## Structure

| Folder | What is in it |
|---|---|
| `app/` | The app: TypeScript, Three.js and Capacitor |
| `generator/` | Python: from a ride to a `.route` file |
| `docs/` | [Architecture](docs/architecture.md), [facade colors](docs/facades.md) and [credits](docs/credits.md) |

`data/` (rides, downloads and generated routes) is created on your machine and is never committed.

## Tests

```bash
npm --prefix app test
```

```bash
uv run --project generator pytest generator
```

With routes in `app/public/routes/`, the app tests also check every chunk of their scenery.

## Privacy

- Rides never leave your computer. The generator asks the map services for rectangles rounded to kilometers, never for the track itself. **The exception is the optional `facades` command**, which asks the Catastro for a photo of each house along the route, one by one: that list reveals where the route goes.
- A `.route` file does contain personal data: the track, your power, and the date, weight, FTP and maximum heart rate recorded in the ride. Think twice before sharing one. By default the generator cuts 300 m off each end, but that does not guarantee that your home stays hidden: if you rode past it halfway through, it is still there.
- Sessions stay on the iPad until you export them.

## Safety

The app controls the resistance of a trainer. Targets are capped at 400 W and 16 % (700 W in workouts), it eases off when cadence collapses and releases the trainer when you leave. It is still hobby software: be ready to stop, and use it at your own risk.

## Built on the work of others

- **Maps:** IGN/CNIG, Dirección General del Catastro, the Spanish Ministry for the Ecological Transition (MITECO), OpenStreetMap contributors and Overture Maps Foundation.
- **Cars:** models by Daniel Zhabotinsky, Atlas, ziomek.jakub, Tomaso, Comrade1280 and Max (CC BY 4.0), modified.
- **Rider's body:** the MakeHuman team (CC0), modified.
- **Sounds and textures:** Joseph Sardin, Axeline T. and DenisChardonnet on BigSoundBank, and Poly Haven (CC0).
- **Code:** Three.js, Capacitor, its Bluetooth plugin and the Python libraries of the generator.

Every link, license and change is in [docs/credits.md](docs/credits.md). If your work is here and something is wrong or missing, please open an issue.

## License

The code is [MIT](LICENSE): use it, change it and share it, keeping the notice. The 3D models, textures, sounds and map data have [their own licenses](docs/credits.md).

Images on this page: map data © OpenStreetMap contributors (ODbL), aerial photo and terrain © IGN/CNIG (CC BY 4.0), buildings © Dirección General del Catastro.

This is a personal project, shared as it is. It is not affiliated with any brand of trainers, bikes, cars or training platforms.
