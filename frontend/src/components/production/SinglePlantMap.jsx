import React from "react";
import WdMap, { WdMarker } from "../map/WdMap";

// Read-only map (satellite by default) with a marker at the site. `height="fill"`
// makes it fill its (flex) container instead of a fixed height. The map keeps
// its centre when the card around it resizes.
export default function SinglePlantMap({ latitude, longitude, name, height = 220 }) {
  const fill = height === "fill";
  const box = fill ? { flex: 1, minHeight: 240, height: "100%" } : { height };
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (latitude == null || longitude == null || latitude === "" || longitude === "" || Number.isNaN(lat) || Number.isNaN(lng)) {
    return (
      <div style={{ ...box, display: "flex", alignItems: "center", justifyContent: "center", border: "1px solid var(--line)", borderRadius: 2, color: "var(--mut)", fontSize: "0.75rem" }}>
        No coordinates for this plant
      </div>
    );
  }
  return (
    <WdMap
      storageKey="plant"
      defaultMode="satellite"
      center={[lng, lat]}
      zoom={13}
      followCenter
      scrollZoom={false}
      style={{ ...box, borderRadius: 2, border: "1px solid var(--line)" }}
      ariaLabel={name ? `Location of ${name}` : "Location"}
    >
      <WdMarker lngLat={[lng, lat]} title={name} tooltip={name ? <span>{name}</span> : null}>
        <span className="wd-dot" />
      </WdMarker>
    </WdMap>
  );
}
