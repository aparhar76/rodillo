# Credits and licenses

The code is under the [MIT license](../LICENSE). It does not cover what is listed here: everything made by someone else, with its author and license.

## Map data

Downloaded by the generator on your computer. The routes you create derive from it and must carry this attribution, which the app shows in its first screen. The demo route (`app/public/demo/demo.route`) and the images in `docs/media/` are the only derived data in this repository.

| Data | Author | License |
|---|---|---|
| Terrain, aerial photos and LiDAR | IGN/CNIG, scne.es | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Buildings and facade photos | Dirección General del Catastro | Free to use crediting the author |
| Forest map (MFE25) | Ministerio para la Transición Ecológica y el Reto Demográfico | Free to use crediting the author |
| Roads, railways, rivers and everything else | [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, also through [Geofabrik](https://download.geofabrik.de) | ODbL 1.0 |
| Terrain outside Spain | [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) by Mapzen, on AWS. In Europe, produced using Copernicus data and information funded by the European Union (EU-DEM); elsewhere, SRTM and GMTED2010 courtesy of the U.S. Geological Survey. [Full list by country](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) | Each source has its own, all with attribution |
| Land cover outside Spain | © ESA WorldCover project / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium, [10.5281/zenodo.7254221](https://doi.org/10.5281/zenodo.7254221) | CC BY 4.0 |
| Shops and bars missing in OpenStreetMap | [Overture Maps Foundation](https://docs.overturemaps.org/attribution/) | CDLA Permissive 2.0, Apache 2.0 and CC0 1.0 |

## Textures

`app/public/tex/`, resized. All CC0, from Poly Haven: [asphalt_02](https://polyhaven.com/a/asphalt_02), [mossy_stone_wall](https://polyhaven.com/a/mossy_stone_wall), [concrete_moss](https://polyhaven.com/a/concrete_moss), [leafy_grass](https://polyhaven.com/a/leafy_grass), [leaves_forest_ground](https://polyhaven.com/a/leaves_forest_ground), [clay_roof_tiles_02](https://polyhaven.com/a/clay_roof_tiles_02) and [damaged_plaster](https://polyhaven.com/a/damaged_plaster). Leaves, branches and grass are drawn by code (`app/tools/leaves.py`), and so is the rock (`app/tools/rock.py`).

The shop interiors (`backgrounds.webp`) were generated with an AI image model.

## Rider

`app/src/valley/rider.json` and `riderLight.json`: the body comes from the base mesh, shape targets and bone weights of [MakeHuman](https://github.com/makehumancommunity/makehuman), by Data Collection AB, Joel Palmius, Jonas Hauquier and the MakeHuman team, [CC0 1.0](https://github.com/makehumancommunity/makehuman/blob/master/LICENSE.md). Changes: made leaner, posed on the bike, simplified and dressed; clothes, helmet, glasses and shoes are drawn by code (`app/tools/rider.py`).

## Sounds

`app/public/sounds/` and the hub in `app/src/valley/sounds.json`, trimmed by `app/tools/sounds.py`. All CC0, from [BigSoundBank](https://bigsoundbank.com/licenses.html): [car](https://bigsoundbank.com/car-passing-50km-h-3-s2987.html), [motorcycle](https://bigsoundbank.com/2-motorcycle-passing-s0906.html) and [bicycle wheel](https://bigsoundbank.com/bicycle-rear-wheel-s0140.html) by Joseph Sardin; [passenger train](https://bigsoundbank.com/passage-of-a-train-6-s3416.html) and [freight train](https://bigsoundbank.com/freight-train-crossing-s3341.html) by Joseph Sardin and Axeline T.; [horn](https://bigsoundbank.com/recent-car-horn-2-s0258.html) by DenisChardonnet.

## Cars

`app/public/cars/`. All [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), from Sketchfab through [Objaverse](https://huggingface.co/datasets/allenai/objaverse). Changes: simplified, retextured, recolored and given invented license plates (`app/tools/cars.py`).

| In the app | Original | Author |
|---|---|---|
| `supermini` | [Modern Hatchback - Low Poly model](https://sketchfab.com/3d-models/055ff8a21b8d4d279debca089e2fafcd) | Daniel Zhabotinsky |
| `threeDoor` | [Fiat Punto mk2 - Low poly model](https://sketchfab.com/3d-models/f57b9138ff96450e8d359304b15fc3de) | Daniel Zhabotinsky |
| `small` | [Nissan Micra](https://sketchfab.com/3d-models/7b23a6f6c4494647ae613963d21da89f) | Atlas (Atlasmodels) |
| `hatchback` | [Skoda Fabia II, PBR](https://sketchfab.com/3d-models/d4ac03f054b04160945c13ac75cefa5d) | ziomek.jakub |
| `sedan` | [Generic sedan 2010 - Low poly model](https://sketchfab.com/3d-models/7fd6e15785fa4aa9bfd6e31eb7c97ba6) | Daniel Zhabotinsky |
| `suv` | [Generic SUV - Low poly model](https://sketchfab.com/3d-models/2866efdfa943484391ef8313768e074d) | Daniel Zhabotinsky |
| `wagon` | [Audi A4 B5.5 Avant](https://sketchfab.com/3d-models/2f6aea1435bd4ad093146c019c8e0fb6) | Tomaso (Tomasoo) |
| `minivan` | [Generic passenger car pack](https://sketchfab.com/3d-models/20f9af9b8a404d5cb022ac6fe87f21f5) | Comrade1280 |
| `van` | [Mercedes Benz Sprinter 2006](https://sketchfab.com/3d-models/f69de1315bb049c8946d57f6006acd73) | Max (Max-5532) |

Some models show the badge of their maker. The names and logos belong to their owners, who have nothing to do with this project.

## Ideas

- [REZVIVO](https://github.com/thpg/rezvivo), by thpg, draws roads anywhere in the world from OpenStreetMap and global terrain. Reading about it encouraged us to leave Spain and to let the recorded altitude rule on the road. None of its code or assets is used here.

## Code

Three.js (MIT), Capacitor (MIT) and `@capacitor-community/bluetooth-le` (MIT) in the app; numpy, scipy, Pillow, pyproj, tifffile, imagecodecs, requests, shapely, pyshp, laspy and DuckDB in the generator, each with its own license. `generator/generator/certificates/` holds the public intermediate certificate of the FNMT, which the Catastro server does not send.
