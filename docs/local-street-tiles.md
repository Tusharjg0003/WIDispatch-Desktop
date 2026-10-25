# Local street map tiles

The street map on every WIDispatch map is self-hosted: OpenStreetMap vector tiles for Saudi
Arabia in one [PMTiles](https://docs.protomaps.com/pmtiles/) file, served by
the WIDispatch backend and drawn in the browser with MapLibre and the Protomaps
basemap style. The browser fetches nothing from outside servers for it.

| Piece | Where | Size |
|---|---|---|
| Tiles (`ksa.pmtiles`) | outside the repo, `TILES_DIR` (default `~/WIDispatchData/tiles`), served at `GET /tiles/ksa.pmtiles` | ~530 MB |
| Label fonts (Noto Sans Regular / Medium / Italic) | `frontend/public/basemap/fonts/` | ~12 MB |
| Map icons (sprites, light + dark) | `frontend/public/basemap/sprites/v4/` | <1 MB |
| Style | npm `@protomaps/basemaps` (layers are built in code) | — |
| Reader | npm `pmtiles` (`pmtiles://` protocol for MapLibre) | — |

If the backend has no tile file, every map falls back to the public
OpenStreetMap tiles (the browser then fetches them from tile.openstreetmap.org).

The tile file is kept out of the repository (and out of OneDrive) because of
its size. Each machine or server that runs the backend needs a copy.

## Making the tile file

1. Download `go-pmtiles` for your platform from the official releases:
   <https://github.com/protomaps/go-pmtiles/releases> (check the SHA-256 against
   the digest shown on the release page).
2. Pick a daily world build from <https://build-metadata.protomaps.dev/builds.json>
   (e.g. `20261021.pmtiles`) and cut out Saudi Arabia, to zoom 14:

   ```bash
   pmtiles extract https://build.protomaps.com/20261021.pmtiles ksa.pmtiles --bbox=34.0,15.8,56.0,32.7 --maxzoom=14
   ```

   Only the needed byte ranges are downloaded (~560 MB). Add `--dry-run` first
   to see the size. Without `--maxzoom` (full zoom 15) it is ~1.1 GB; with
   `--maxzoom=13` ~270 MB.
3. Put `ksa.pmtiles` in `TILES_DIR` (or set `TILES_DIR` for the backend to the
   folder that holds it). The backend serves it with HTTP range requests; no
   restart is needed for a new file.

The current file was made on 2026-10-22 from build `20261021` (tiles schema
4.15.2) with go-pmtiles 1.31.2. Re-run the extract to pick up newer OpenStreetMap
data; keep `@protomaps/basemaps` on a version that matches the tiles' schema
major version (4.x).

## Fonts and icons

From <https://github.com/protomaps/basemaps-assets> (`fonts/` and `sprites/v4/`).
All 256 glyph ranges of the three fonts the style uses are included, so any
script in OpenStreetMap names (Arabic included) renders. MapLibre shapes Arabic
itself, so no RTL text plugin is needed.

## Licences

- Map data: © OpenStreetMap contributors, ODbL. Credited on the map.
- Tiles: Protomaps basemap build (ODbL data, the schema is BSD-3-Clause).
- Fonts: Noto Sans, SIL Open Font License (`frontend/public/basemap/fonts/OFL.txt`).
- Icons: derived from tangrams/icons, MIT (`frontend/public/basemap/sprites/LICENSE.md`).

Satellite imagery (Esri) and terrain (AWS Terrain Tiles) are still external;
imagery needs a licence to self-host.
