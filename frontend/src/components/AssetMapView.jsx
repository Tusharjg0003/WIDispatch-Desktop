import React, { useMemo } from "react";
import WdMap, { WdMarker } from "./map/WdMap";
import AssetSymbol from "./map/AssetSymbol";
import AssetSourceBadge from "./AssetSourceBadge";
import "./AssetMapView.css";

const statusLabel = (s) => (s ? s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "Unknown");
const gov = (a) => (a.governorate && a.governorate !== "NULL" ? a.governorate : "Unknown");

const validCoord = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) &&
  Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
  !(lat === 0 && lng === 0);

export default function AssetMapView({ assets, onView, onEdit, canEdit = () => true, showSource = false }) {
  const located = useMemo(() => assets.filter((a) => validCoord(a.latitude, a.longitude)), [assets]);
  const points = useMemo(() => located.map((a) => [a.longitude, a.latitude]), [located]);

  return (
    <div className="map-view-container">
      <div className="map-header">
        <h3>Asset Locations</h3>
        <p>Showing {located.length} assets with location data</p>
      </div>
      <div className="map-container">
        {located.length === 0 ? (
          <div className="map-loading"><p>None of these assets have valid coordinates to map.</p></div>
        ) : (
          <WdMap storageKey="assets" fit={points} fitMode="overview" fitSingleZoom={9} style={{ height: "100%", width: "100%" }} ariaLabel="Asset locations">
            {located.map((a) => {
              const label = `${a.name || a.id}, ${statusLabel(a.status)}`;
              return (
                <WdMarker
                  key={`${a.category}-${a.id}`}
                  lngLat={[a.longitude, a.latitude]}
                  title={label}
                  tooltip={(
                    <div className="asset-tooltip">
                      <strong>{a.name || a.id}</strong><br />
                      <span className="tooltip-id">ID: {a.id}</span><br />
                      <span className="tooltip-status">Status: {statusLabel(a.status)}</span><br />
                      <span className="tooltip-location">{a.region || "Unknown"}, {gov(a)}</span>
                    </div>
                  )}
                  popup={(
                    <div className="asset-popup">
                      <h4>{a.name || a.id}</h4>
                      <p><strong>ID:</strong> {a.id}</p>
                      <p><strong>Status:</strong> {statusLabel(a.status)}</p>
                      <p><strong>Region:</strong> {a.region || "Unknown"}</p>
                      <p><strong>Governorate:</strong> {gov(a)}</p>
                      {showSource && <p><strong>Source:</strong> <AssetSourceBadge source={a.source} /></p>}
                      <div className="popup-actions">
                        <button type="button" className="popup-btn view-btn" onClick={() => onView(a)}>View Details</button>
                        {canEdit(a) && <button type="button" className="popup-btn edit-btn" onClick={() => onEdit(a)}>Edit</button>}
                      </div>
                    </div>
                  )}
                >
                  <AssetSymbol category={a.category} status={a.status} />
                </WdMarker>
              );
            })}
          </WdMap>
        )}
      </div>
    </div>
  );
}
