// Keeping a map on Saudi Arabia, whatever the shape of its box.
//
// A fixed pan limit (maxBounds) can't work for every box: MapLibre won't zoom
// out further than the limit allows, so a wide, short map could never show the
// Kingdom from Tabuk to Jizan. Instead the limits are worked out from the map's
// size: the furthest zoom-out is the one that frames the whole Kingdom, and the
// pan limit is that view plus a margin. Recompute when the box resizes.

import { MercatorCoordinate } from "maplibre-gl";
import { KSA_BOUNDS } from "./mapStyle";

const TILE = 512; // MapLibre world size at zoom 0, in px

/** The camera that frames `bounds` in a w × h px box (no map state needed). */
function cameraFor(bounds, width, height, padding = 20) {
  const [[w, s], [e, n]] = bounds;
  const a = MercatorCoordinate.fromLngLat([w, n]);
  const b = MercatorCoordinate.fromLngLat([e, s]);
  const spanX = Math.abs(b.x - a.x);
  const spanY = Math.abs(b.y - a.y);
  const usableW = Math.max(1, width - 2 * padding);
  const usableH = Math.max(1, height - 2 * padding);
  const zoom = Math.log2(Math.min(usableW / (spanX * TILE), usableH / (spanY * TILE)));
  const center = new MercatorCoordinate((a.x + b.x) / 2, (a.y + b.y) / 2).toLngLat();
  return { center: [center.lng, center.lat], zoom };
}

/** Lng/lat box a w × h px view covers at `zoom` around `center`. */
function viewBounds(center, zoom, width, height) {
  const c = MercatorCoordinate.fromLngLat(center);
  const scale = TILE * 2 ** zoom;
  const dx = width / scale / 2;
  const dy = height / scale / 2;
  const nw = new MercatorCoordinate(c.x - dx, Math.max(0, c.y - dy)).toLngLat();
  const se = new MercatorCoordinate(c.x + dx, Math.min(1, c.y + dy)).toLngLat();
  return [[nw.lng, se.lat], [se.lng, nw.lat]];
}

/**
 * Sets the map's zoom-out and pan limits for its current size: it can zoom out
 * just past the whole Kingdom and pan a little beyond it. Returns the camera
 * that frames the Kingdom.
 */
export function applyKingdomLimits(map, padding = 20) {
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  if (!width || !height) return null;
  const kingdom = cameraFor(KSA_BOUNDS, width, height, padding);
  // A bit of room to pan and to zoom out, so the edges can be centred.
  const minZoom = Math.max(0, kingdom.zoom - 0.35);
  const [[w, s], [e, n]] = viewBounds(kingdom.center, minZoom, width, height);
  const marginX = (e - w) * 0.15;
  const marginY = (n - s) * 0.15;
  map.setMaxBounds(null);
  map.setMinZoom(minZoom);
  map.setMaxBounds([[Math.max(-180, w - marginX), Math.max(-85, s - marginY)], [Math.min(180, e + marginX), Math.min(85, n + marginY)]]);
  return kingdom;
}

const KSA_AREA = (KSA_BOUNDS[1][0] - KSA_BOUNDS[0][0]) * (KSA_BOUNDS[1][1] - KSA_BOUNDS[0][1]);

/**
 * For an overview map: frame the whole Kingdom, unless the points sit in one
 * part of it (a filtered list, one region), then frame just them.
 */
export function overviewTarget(points) {
  if (!points?.length) return { bounds: KSA_BOUNDS };
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of points) {
    if (x < w) w = x; if (x > e) e = x;
    if (y < s) s = y; if (y > n) n = y;
  }
  const area = Math.max(0, e - w) * Math.max(0, n - s);
  return area < KSA_AREA * 0.25 ? { points: [[w, s], [e, n]], single: points.length === 1 ? points[0] : null } : { bounds: KSA_BOUNDS };
}
