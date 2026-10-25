import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Map as MapLibre, Marker, NavigationControl, Popup } from "maplibre-gl";
import { Map as MapIcon, Satellite } from "lucide-react";
import "./setup";
import { flavorFor, swapBasemap } from "./basemap";
import {
  KSA_BOUNDS, applyBaseMode, applyMaskColor, buildStyle, useBaseMap, useStreetSource,
} from "./mapStyle";
import { applyKingdomLimits, overviewTarget } from "./framing";
import { useTheme } from "../../contexts/ThemeContext";
import "./WdMap.css";

// The map used everywhere in WIDispatch (MapLibre). It brings the shared base
// map — the self-hosted street map, satellite imagery, only Saudi Arabia
// visible, light/dark — and a Map / Satellite switch remembered per kind of
// map (`storageKey`). Content is declarative: <WdMarker> children and `lines`.
//
// Coordinates are [lng, lat] throughout (GeoJSON order).

const MapContext = createContext(null);
/** The MapLibre map once it has loaded (null before). */
const useWdMap = () => useContext(MapContext);

const EMPTY = { type: "FeatureCollection", features: [] };
const LINE_LAYERS = [
  {
    id: "wd-lines", type: "line", source: "wd-lines", filter: ["!", ["get", "dashed"]],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": ["get", "width"], "line-opacity": ["get", "opacity"] },
  },
  {
    id: "wd-lines-dashed", type: "line", source: "wd-lines", filter: ["get", "dashed"],
    paint: { "line-color": ["get", "color"], "line-width": ["get", "width"], "line-opacity": ["get", "opacity"], "line-dasharray": [2, 1.5] },
  },
];

const boundsOf = (points) => {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of points) {
    if (x < w) w = x; if (x > e) e = x;
    if (y < s) s = y; if (y > n) n = y;
  }
  return [[w, s], [e, n]];
};

/**
 * @param {object} props
 * @param {string} props.storageKey       which kind of map (remembers Map / Satellite)
 * @param {"streets"|"satellite"} [props.defaultMode]
 * @param {[number,number]} [props.center] [lng, lat] to open on (else the whole Kingdom, or the fitted points)
 * @param {number} [props.zoom]
 * @param {Array<[number,number]>} [props.fit]  points to frame
 * @param {"points"|"overview"} [props.fitMode]  "overview": the whole Kingdom unless the points sit in one part of it
 * @param {string} [props.fitKey]          refit when this changes (default: the points)
 * @param {boolean} [props.followCenter]   pan when `center` changes
 * @param {Array} [props.lines]            [{ id, coordinates, color, width, opacity, dashed, tooltip }]
 * @param {(lngLat:[number,number], e) => void} [props.onClick]  a click on the map (not on a marker)
 */
export default function WdMap({
  storageKey,
  defaultMode = "streets",
  center,
  zoom = 10,
  fit,
  fitKey,
  fitMode = "points",
  fitMaxZoom = 12,
  fitSingleZoom = 10,
  fitPadding = 40,
  followCenter = false,
  scrollZoom = true,
  lines = [],
  onClick,
  cursor,
  showSwitch = true,
  className = "",
  style,
  ariaLabel = "Map",
  children,
}) {
  const { theme } = useTheme();
  const wrapRef = useRef(null);
  const mapEl = useRef(null);
  const mapRef = useRef(null);
  const handlers = useRef({});
  const applied = useRef({ flavor: flavorFor(theme) });
  const [loaded, setLoaded] = useState(null);
  const [mode, setMode] = useBaseMap(storageKey, defaultMode);
  const streetSource = useStreetSource();
  handlers.current.onClick = onClick;

  // ---- Create once ------------------------------------------------------------
  useEffect(() => {
    const map = new MapLibre({
      container: mapEl.current,
      style: buildStyle({ flavor: applied.current.flavor, sources: { "wd-lines": { type: "geojson", data: EMPTY } }, layers: LINE_LAYERS }),
      // Limits and framing are set on load, from the box size (see framing.js).
      ...(center ? { center, zoom } : { bounds: KSA_BOUNDS, fitBoundsOptions: { padding: 20 } }),
      renderWorldCopies: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      scrollZoom,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new NavigationControl({ showCompass: false }), "top-left");

    const tip = new Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "wd-map-tip" });
    map.on("mousemove", (e) => {
      const hit = map.queryRenderedFeatures(e.point, { layers: ["wd-lines", "wd-lines-dashed"] }).find((f) => f.properties.tooltip);
      map.getCanvas().style.cursor = hit ? "pointer" : handlers.current.cursor || "";
      if (hit) tip.setLngLat(e.lngLat).setText(hit.properties.tooltip).addTo(map);
      else tip.remove();
    });
    map.on("mouseout", () => tip.remove());
    map.on("click", (e) => {
      // Clicks on markers belong to the marker.
      if (e.originalEvent?.target?.closest?.(".maplibregl-marker")) return;
      handlers.current.onClick?.([e.lngLat.lng, e.lngLat.lat], e);
    });
    // Once someone pans or zooms, a resize no longer re-frames the map.
    map.on("movestart", (e) => { if (e.originalEvent) handlers.current.userMoved = true; });
    map.on("load", () => {
      applyMaskColor(map);
      handlers.current.frame?.(map);
      setLoaded(map);
    });

    // Cards and panels change size after the map mounts: new limits, and the
    // same framing for the new shape.
    let pending = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        map.resize();
        if (map.loaded() || map.isStyleLoaded()) handlers.current.frame?.(map);
      });
    });
    observer.observe(wrapRef.current);
    return () => {
      cancelAnimationFrame(pending);
      observer.disconnect();
      tip.remove();
      map.remove();
      mapRef.current = null;
      setLoaded(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const live = loaded && loaded === mapRef.current ? loaded : null;

  // ---- Base map: theme, Map / Satellite, where the streets come from -------------
  useEffect(() => {
    if (!live) return;
    const flavor = flavorFor(theme);
    if (applied.current.flavor !== flavor) {
      swapBasemap(live, flavor, "streets");
      applied.current = { flavor };
    }
    applyBaseMode(live, { mode, streetSource, theme });
    // The theme attribute lands after this effect (ThemeProvider is a parent).
    const frame = requestAnimationFrame(() => live === mapRef.current && applyMaskColor(live));
    return () => cancelAnimationFrame(frame);
  }, [live, theme, mode, streetSource]);

  useEffect(() => {
    if (!live) return;
    live.scrollZoom[scrollZoom ? "enable" : "disable"]();
  }, [live, scrollZoom]);

  handlers.current.cursor = cursor;
  useEffect(() => {
    if (live) live.getCanvas().style.cursor = cursor || "";
  }, [live, cursor]);

  // ---- Framing ---------------------------------------------------------------------
  // Limits always follow the box; the view is re-framed until the user moves it.
  handlers.current.frame = (map) => {
    const kingdom = applyKingdomLimits(map);
    if (handlers.current.userMoved) return;
    const points = handlers.current.fit;
    const opts = handlers.current.fitOptions;
    if (points?.length) {
      const target = opts.fitMode === "overview" ? overviewTarget(points) : { points: points.length === 1 ? null : boundsOf(points), single: points.length === 1 ? points[0] : null };
      if (target.bounds) { if (kingdom) map.jumpTo(kingdom); }
      else if (target.single) map.jumpTo({ center: target.single, zoom: opts.fitSingleZoom });
      else map.fitBounds(target.points, { padding: opts.fitPadding, maxZoom: opts.fitMaxZoom, duration: 0 });
    } else if (handlers.current.center) {
      map.jumpTo({ center: handlers.current.center, zoom: opts.zoom });
    } else if (kingdom) {
      map.jumpTo(kingdom);
    }
  };
  handlers.current.fit = fit;
  handlers.current.center = center;
  handlers.current.fitOptions = { fitMode, fitSingleZoom, fitPadding, fitMaxZoom, zoom };

  // New points (data or filters changed): frame them afresh.
  const fitSignature = fitKey ?? (fit ? fit.map((p) => p.join(",")).join(";") : "");
  const firstFit = useRef(true);
  useEffect(() => {
    if (!live) return;
    if (firstFit.current) { firstFit.current = false; return; } // load already framed it
    if (!fit?.length) return;
    handlers.current.userMoved = false;
    handlers.current.frame(live);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, fitSignature]);

  const centerKey = center ? center.join(",") : "";
  useEffect(() => {
    if (!live || !followCenter || !center) return;
    live.easeTo({ center, duration: 300 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, followCenter, centerKey]);

  // ---- Lines -------------------------------------------------------------------------
  useEffect(() => {
    if (!live) return;
    live.getSource("wd-lines")?.setData({
      type: "FeatureCollection",
      features: lines.filter((l) => l.coordinates?.length >= 2).map((l) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates: l.coordinates },
        properties: { id: l.id, color: l.color || "#00a3e0", width: l.width ?? 3, opacity: l.opacity ?? 0.85, dashed: !!l.dashed, tooltip: l.tooltip || "" },
      })),
    });
  }, [live, lines]);

  return (
    <div ref={wrapRef} className={`wd-map ${className}`} style={style} role="region" aria-label={ariaLabel}>
      <div ref={mapEl} className="wd-map__canvas" />
      {showSwitch && (
        <div className="wd-map__switch" role="group" aria-label="Base map">
          <button type="button" className={mode === "streets" ? "is-active" : ""} aria-pressed={mode === "streets"} onClick={() => setMode("streets")} title="Map view">
            <MapIcon size={13} aria-hidden="true" /><span>Map</span>
          </button>
          <button type="button" className={mode === "satellite" ? "is-active" : ""} aria-pressed={mode === "satellite"} onClick={() => setMode("satellite")} title="Satellite view">
            <Satellite size={13} aria-hidden="true" /><span>Satellite</span>
          </button>
        </div>
      )}
      <MapContext.Provider value={live}>{live && children}</MapContext.Provider>
    </div>
  );
}

/**
 * A marker drawn by React. `children` is the marker itself; `tooltip` shows on
 * hover, `popup` opens on click.
 */
export function WdMarker({
  lngLat, children, tooltip, popup, onClick, title, draggable = false, onDragEnd, anchor = "center", className = "",
}) {
  const map = useWdMap();
  const el = useMemo(() => document.createElement("div"), []);
  const tipEl = useMemo(() => document.createElement("div"), []);
  const popEl = useMemo(() => document.createElement("div"), []);
  const markerRef = useRef(null);
  const handlers = useRef({});
  handlers.current = { onClick, onDragEnd };

  useEffect(() => {
    if (!map) return undefined;
    el.className = `wd-marker ${className}`;
    const marker = new Marker({ element: el, anchor, draggable }).setLngLat(lngLat).addTo(map);
    markerRef.current = marker;

    const tip = tooltip ? new Popup({ closeButton: false, closeOnClick: false, offset: 16, className: "wd-map-tip" }).setDOMContent(tipEl) : null;
    const showTip = () => tip && !marker.getPopup()?.isOpen() && tip.setLngLat(marker.getLngLat()).addTo(map);
    const hideTip = () => tip?.remove();
    el.addEventListener("mouseenter", showTip);
    el.addEventListener("mouseleave", hideTip);

    if (popup) marker.setPopup(new Popup({ offset: 18, className: "wd-map-popup", maxWidth: "300px" }).setDOMContent(popEl));
    const click = (e) => {
      hideTip();
      handlers.current.onClick?.(e);
    };
    const key = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      if (marker.getPopup()) marker.togglePopup();
      handlers.current.onClick?.(e);
    };
    el.addEventListener("click", click);
    el.addEventListener("keydown", key);
    marker.on("dragstart", hideTip);
    marker.on("dragend", () => {
      const p = marker.getLngLat();
      handlers.current.onDragEnd?.([p.lng, p.lat]);
    });
    return () => {
      el.removeEventListener("mouseenter", showTip);
      el.removeEventListener("mouseleave", hideTip);
      el.removeEventListener("click", click);
      el.removeEventListener("keydown", key);
      tip?.remove();
      marker.remove();
      markerRef.current = null;
    };
    // Rebuilt only when what the marker *is* changes; position updates below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, draggable, anchor, !!tooltip, !!popup, className]);

  useEffect(() => {
    markerRef.current?.setLngLat(lngLat);
  }, [lngLat[0], lngLat[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (title) el.title = title; else el.removeAttribute("title");
    el.setAttribute("aria-label", title || "Map marker");
    if (onClick || popup) { el.setAttribute("role", "button"); el.tabIndex = 0; } else { el.removeAttribute("role"); el.removeAttribute("tabindex"); }
  }, [el, title, onClick, popup]);

  return (
    <>
      {createPortal(children, el)}
      {tooltip && createPortal(tooltip, tipEl)}
      {popup && createPortal(popup, popEl)}
    </>
  );
}
