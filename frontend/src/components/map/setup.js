// One-time MapLibre setup shared by every map: the worker bundled by Vite (no
// CDN) and the pmtiles:// reader for the self-hosted street map.

import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { registerPmtiles } from "./basemap";

setWorkerUrl(workerUrl);
registerPmtiles();
