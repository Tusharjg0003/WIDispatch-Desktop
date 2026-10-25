import React from "react";
import WdMap, { WdMarker } from "./map/WdMap";

const POINT_ZOOM = 9;

// "" (an empty form field) coerces to 0 via Number(), not NaN, which would
// otherwise be misread as a deliberately-placed (0, 0) — Null Island.
const toCoord = (v) => (v === "" || v == null ? NaN : Number(v));
const validCoord = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

// Click-to-place coordinate picker. `latitude`/`longitude` are the current
// (possibly empty-string) form values; `onChange(lat, lng)` fires with plain
// numbers whenever the map is clicked or the pin is dragged. The map follows
// coordinates typed into the X/Y inputs.
export default function MapLocationPicker({
  latitude,
  longitude,
  onChange,
  className = "af__map",
  canvasClassName = "af__map-canvas",
  showInstructionHeader = false,
  instructionTitle = "Select Location on Map",
  instructionText = "Click on the map to select the exact location of your asset, or enter coordinates manually above.",
}) {
  const lat = toCoord(latitude);
  const lng = toCoord(longitude);
  const hasPoint = validCoord(lat, lng);

  return (
    <div className={className}>
      {showInstructionHeader && (
        <div className="map-header">
          <h4>{instructionTitle}</h4>
          <p>{instructionText}</p>
        </div>
      )}
      <WdMap
        storageKey="location-picker"
        className={canvasClassName}
        fit={hasPoint ? [[lng, lat]] : undefined}
        fitKey="once"
        fitSingleZoom={POINT_ZOOM}
        center={hasPoint ? [lng, lat] : undefined}
        followCenter={hasPoint}
        cursor="crosshair"
        onClick={([x, y]) => onChange(y, x)}
        ariaLabel="Pick a location"
      >
        {hasPoint && (
          <WdMarker lngLat={[lng, lat]} draggable title="Selected location (drag to adjust)" onDragEnd={([x, y]) => onChange(y, x)}>
            <span className="wd-dot" />
          </WdMarker>
        )}
      </WdMap>
      <p className="af__map-hint">Click the map, or drag the pin, to set the X/Y coordinates.</p>
    </div>
  );
}
