// The self-hosted street map: OpenStreetMap vector tiles for Saudi Arabia in
// one PMTiles file served by the WIDispatch backend (/tiles/ksa.pmtiles),
// drawn with the Protomaps basemap style. Fonts and icons are bundled in
// /public/basemap. Nothing here talks to an outside server.

import { addProtocol } from "maplibre-gl";
import { Protocol } from "pmtiles";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { API_BASE } from "../../api/client";

const LOCAL_TILES_URL = `${API_BASE}/tiles/ksa.pmtiles`;
const BM_PREFIX = "bm-";

let registered = false;
/** Lets MapLibre read pmtiles:// sources (once per page). */
export function registerPmtiles() {
  if (registered) return;
  addProtocol("pmtiles", new Protocol().tile);
  registered = true;
}

const origin = () => (typeof window === "undefined" ? "" : window.location.origin);
export const glyphsUrl = () => `${origin()}/basemap/fonts/{fontstack}/{range}.pbf`;
export const spriteUrl = (flavor) => `${origin()}/basemap/sprites/v4/${flavor}`;

export const basemapSource = () => ({
  type: "vector",
  url: `pmtiles://${LOCAL_TILES_URL}`,
  attribution: "© OpenStreetMap contributors · Protomaps",
});

export const flavorFor = (theme) => (theme === "light" ? "light" : "dark");

/** The street-map layers for a theme (English names), hidden until shown. */
export function basemapLayers(flavor) {
  return layers("protomaps", namedFlavor(flavor), { lang: "en" }).map((layer) => ({
    ...layer,
    id: BM_PREFIX + layer.id,
    layout: { ...(layer.layout || {}), visibility: "none" },
  }));
}

/** Whether the backend has the tile file (else the map falls back to public tiles). */
export async function localTilesAvailable() {
  try {
    const res = await fetch(LOCAL_TILES_URL, { method: "HEAD", cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

/** Replaces the street-map layers for a new theme, below `beforeId` (shown by applyBaseMode). */
export function swapBasemap(map, flavor, beforeId) {
  for (const layer of map.getStyle().layers) if (layer.id.startsWith(BM_PREFIX)) map.removeLayer(layer.id);
  for (const layer of basemapLayers(flavor)) map.addLayer(layer, beforeId);
  map.setSprite(spriteUrl(flavor));
}

export const basemapLayerIds = (map) => map.getStyle().layers.filter((l) => l.id.startsWith(BM_PREFIX)).map((l) => l.id);
