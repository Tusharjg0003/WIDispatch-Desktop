// The base map every WIDispatch map shares (MapLibre): the self-hosted street
// map (see basemap.js) with a public fallback, Esri satellite imagery with
// place labels, and the mask that leaves only Saudi Arabia visible.
//
// Layer order, bottom to top:
//   bm-* (local streets) · streets (public fallback) · imagery ·
//   labels · mask · mask-seams · outline · [the map's own layers]

import { useSyncExternalStore } from "react";
import { basemapLayerIds, basemapLayers, basemapSource, glyphsUrl, localTilesAvailable, spriteUrl } from "./basemap";

export const KSA_BOUNDS = [[34.4, 16.2], [55.8, 32.3]];
// Pan and zoom-out limits are worked out per map from its size (framing.js).

const BASE_SOURCES = {
  streets: {
    type: "raster",
    tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
    tileSize: 256,
    maxzoom: 19,
    attribution: "© OpenStreetMap contributors",
  },
  imagery: {
    type: "raster",
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    tileSize: 256,
    maxzoom: 19,
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
  },
  labels: {
    type: "raster",
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"],
    tileSize: 256,
    maxzoom: 19,
  },
  mask: { type: "geojson", data: "/gis/ksa-mask.geojson" },
  outline: { type: "geojson", data: "/gis/ksa-outline.geojson" },
};

const BASE_LAYERS_BELOW = [
  // Public tiles, only used when the backend has no local tile file.
  { id: "streets", type: "raster", source: "streets", layout: { visibility: "none" } },
  { id: "imagery", type: "raster", source: "imagery", layout: { visibility: "none" } },
];

/** Over the imagery: its labels, then the mask over everything outside KSA. */
const BASE_LAYERS_ABOVE = [
  { id: "labels", type: "raster", source: "labels", layout: { visibility: "none" } },
  { id: "mask", type: "fill", source: "mask", paint: { "fill-color": "#061420", "fill-opacity": 1, "fill-antialias": false } },
  // The mask is cut into strips (no holes, so no tile artifacts); stroking
  // them in the same colour hides the hairline seams between strips.
  { id: "mask-seams", type: "line", source: "mask", paint: { "line-color": "#061420", "line-width": 1.5 } },
  { id: "outline", type: "line", source: "outline", paint: { "line-color": "#00a3e0", "line-width": 2.2 } },
];

/** A full style: the base map plus a map's own sources and layers on top. */
export function buildStyle({ flavor, sources = {}, layers = [] }) {
  return {
    version: 8,
    glyphs: glyphsUrl(),
    sprite: spriteUrl(flavor),
    sources: { ...BASE_SOURCES, protomaps: basemapSource(), ...sources },
    layers: [...basemapLayers(flavor), ...BASE_LAYERS_BELOW, ...BASE_LAYERS_ABOVE, ...layers],
  };
}

const show = (map, ids, visible) => {
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
};

/**
 * Shows the chosen base map. `mode` is "streets" | "satellite"; `streetSource`
 * "local" | "external" | "checking" (nothing shown while checking).
 */
export function applyBaseMode(map, { mode, streetSource, theme }) {
  show(map, ["streets"], mode === "streets" && streetSource === "external");
  show(map, basemapLayerIds(map), mode === "streets" && streetSource === "local");
  show(map, ["imagery", "labels"], mode === "satellite");
  const dark = theme === "dark";
  if (map.getLayer("streets")) {
    map.setPaintProperty("streets", "raster-saturation", dark ? -0.3 : 0);
    map.setPaintProperty("streets", "raster-brightness-max", dark ? 0.75 : 1);
  }
}

/** Outside the Kingdom takes the app background colour. */
export function applyMaskColor(map) {
  const backdrop = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (!backdrop) return;
  if (map.getLayer("mask")) map.setPaintProperty("mask", "fill-color", backdrop);
  if (map.getLayer("mask-seams")) map.setPaintProperty("mask-seams", "line-color", backdrop);
}

// ---- Where the street map comes from (checked once per page load) ------------

let streetSource = "checking";
const streetListeners = new Set();
let streetCheck = null;
function checkStreets() {
  if (!streetCheck) {
    streetCheck = localTilesAvailable().then((ok) => {
      streetSource = ok ? "local" : "external";
      for (const fn of streetListeners) fn();
    });
  }
  return streetCheck;
}

/** "checking" until the backend answers, then "local" or "external". */
export function useStreetSource() {
  return useSyncExternalStore(
    (notify) => {
      streetListeners.add(notify);
      checkStreets();
      return () => streetListeners.delete(notify);
    },
    () => streetSource,
  );
}

// ---- Map / Satellite choice, remembered per kind of map -------------------------

const BASEMAPS = ["streets", "satellite"];
const storageKeyFor = (key) => `widispatch.basemap.${key}`;
const CHANGE_EVENT = "widispatch:basemap";
const memory = new Map(); // key -> mode, when storage is unavailable

const readMode = (key, fallback) => {
  try {
    const value = window.localStorage.getItem(storageKeyFor(key));
    return BASEMAPS.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
};

/** The base map chosen for maps of this kind, and a setter shared by all of them. */
export function useBaseMap(key, fallback = "streets") {
  const mode = useSyncExternalStore(
    (notify) => {
      const onChange = (e) => { if (!e.detail || e.detail === key) notify(); };
      const onStorage = (e) => { if (e.key === storageKeyFor(key)) notify(); };
      window.addEventListener(CHANGE_EVENT, onChange);
      window.addEventListener("storage", onStorage);
      return () => {
        window.removeEventListener(CHANGE_EVENT, onChange);
        window.removeEventListener("storage", onStorage);
      };
    },
    () => memory.get(key) ?? readMode(key, fallback),
  );
  const setMode = (next) => {
    if (!BASEMAPS.includes(next)) return;
    memory.set(key, next);
    try {
      window.localStorage.setItem(storageKeyFor(key), next);
    } catch {
      // Storage unavailable: the choice lasts for this session.
    }
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: key }));
  };
  return [mode, setMode];
}
