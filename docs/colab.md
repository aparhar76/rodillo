# Generate routes with Google Colab

You can run the Python route generator in the cloud on a standard Google Colab **CPU** runtime (no GPU or secrets needed) and sync finished `.route` files straight to your Mac via Google Drive for Desktop.

## Open the notebook

Open [`notebooks/generate_route_colab.ipynb`](https://colab.research.google.com/github/aparhar76/rodillo/blob/custom/notebooks/generate_route_colab.ipynb) in Google Colab.

## Google Drive folder layout

Cell 1 creates these folders under `MyDrive/rodillo/`:

| Folder | Purpose |
|---|---|
| `MyDrive/rodillo/rides/` | Input `.gpx` or `.fit` files you upload |
| `MyDrive/rodillo/cache/` | Persistent Spanish map, LiDAR, Catastro, and MITECO cache (reused across runs and overlapping routes) |
| `MyDrive/rodillo/routes/` | Output `.route` files ready to import into the local Rodillo web app |

## Why the generator runs on `/content/rodillo/`

Reading and writing thousands of small map tiles directly inside Google Drive's FUSE mount is slow. The notebook keeps the repository and working cache on Colab's local VM disk (`/content/rodillo/`), `rsync`s `MyDrive/rodillo/cache/` in before generating, and `rsync`s new cache files plus the finished `.route` back to Drive afterward.

## Workflow

1. **Mount Google Drive & configure folder paths** — creates `rides/`, `cache/`, and `routes/` if missing and lists available rides.
2. **Clone repo & install `uv`** — clones `aparhar76/rodillo` (or pulls latest if already present) and ensures `rsync` and `uv` are installed.
3. **Select ride & sync cache** — set `GPX_FILENAME`, `ROUTE_NAME`, and optional `OUTPUT_FILENAME` (to rename the hash-named `.route` file). Copies the ride and `rsync`s the cache to local disk.
4. **Run generator** — executes `uv run --project generator generator/route.py create data/rides/<file> --name "<ROUTE_NAME>"` and streams logs.
5. **Sync cache & save `.route` back to Drive** — `rsync`s new cache files back to Drive, saves the `.route` file into `MyDrive/rodillo/routes/`, and prints the final path, file size, and any generator warnings (such as missing Catastro, MITECO, LiDAR, or OpenStreetMap data).
