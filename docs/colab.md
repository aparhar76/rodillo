# Generate routes with Google Colab

You can run the Python route generator in the cloud on a standard Google Colab **CPU** runtime (no GPU or secrets needed) and sync finished `.route` files straight to your Mac via Google Drive for Desktop.

## Open the notebook

Open [`notebooks/generate_route_colab.ipynb`](https://colab.research.google.com/github/aparhar76/rodillo/blob/custom/notebooks/generate_route_colab.ipynb) in Google Colab.

## Google Drive folder layout

Cell 1 creates these folders under `MyDrive/rodillo/`:

| Folder | Purpose |
|---|---|
| `MyDrive/rodillo/rides/` | Input `.gpx` or `.fit` files you upload |
| `MyDrive/rodillo/cache/<country>/` | Per-country persistent map, LiDAR, Catastro, and elevation caches (`es/`, `fr/`, `pt/`, `ch/`, `jp/`) reused across runs and overlapping routes without mixing countries |
| `MyDrive/rodillo/routes/` | Output `.route` files ready to import into the local Rodillo web app |

If you previously stored cache files directly inside `MyDrive/rodillo/cache/`, move them into the matching country subfolder (for example, `pt_mdt`/`pt_mds` into `MyDrive/rodillo/cache/pt/`) to reuse them.

## Why the generator runs on `/content/rodillo/`

Reading and writing thousands of small map tiles directly inside Google Drive's FUSE mount is slow. The notebook keeps the repository on Colab's local VM disk (`/content/rodillo/`), stores each country's local cache under `/content/cache_by_country/<country>/`, symlinks `/content/rodillo/data/cache` to the active country folder, and uses FUSE-friendly `rsync` flags (`-r --ignore-existing --no-perms --no-owner --no-group --no-times --exclude=*.part --info=stats1`) for fast, safe syncing of immutable tiles.

## Workflow

1. **Mount Google Drive & configure folder paths** — creates `rides/`, `cache/`, and `routes/` if missing and lists available rides.
2. **Clone repo, install `uv` & pre-warm environment** — clones `aparhar76/rodillo` on branch `custom` (or updates if already present), ensures `rsync` and `uv` are installed, and runs `uv sync --project /content/rodillo/generator`.
3. **Select ride & sync per-country cache** — set `GPX_FILENAME`, `ROUTE_NAME`, optional `OUTPUT_FILENAME`, and `COUNTRY` (`auto`, `es`, `fr`, `pt`, `ch`, `jp`). Copies the ride, resolves the country code automatically if `COUNTRY == "auto"`, links `/content/rodillo/data/cache` to `/content/cache_by_country/<country>`, and `rsync`s `MyDrive/rodillo/cache/<country>/` to local disk.
4. **Run generator & auto-save `.route`** — configure `TRIM_METERS` (default `0`, overriding the CLI's `300` m trim) and execute `generator/route.py create` with live logs. Loads optional `DGT_USER` / `DGT_PASSWORD` Colab secrets when present (for Portugal 2 m LiDAR). On completion, Cell 4 immediately copies the finished `.route` file to `MyDrive/rodillo/routes/` and syncs the cache back to Drive inside a `finally:` block so a WebSocket disconnect cannot lose your output.
5. **Summary, warnings & optional re-sync** — idempotently re-syncs any new cache files (a fast no-op if Cell 4 already synced), ensures the `.route` file exists in `MyDrive/rodillo/routes/`, and prints the final path, file size, and any generator warnings (`## Notices`).
