import { useMemo, useState } from "react";
import WdMap, { WdMarker } from "../map/WdMap";
import { ENTITY_TYPE_COLORS } from "../../cytoscape/buildCyStyle";
import { useThemeColors } from "../../lib/useCssVar";
import "./NetworkCanvasMapView.css";

// Geographic view of the Network Builder canvas. Ported from the reference
// SWIIMS NetworkCanvasMapView; the marker colours are keyed by WIDispatch canvas
// categories. Positions come from canvasGeoreference (pixelToGeo) once the user
// has pinned >= 2 geo anchors.
const valid = (node) => Number.isFinite(node.lat) && Number.isFinite(node.lng);

export default function NetworkCanvasMapView({
  nodes = [], edges = [], status, readOnly = false, onMoveNode, onCreateRoute,
}) {
  const themeColors = useThemeColors();
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState({ sourceId: null, steps: [] });
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const source = draft.sourceId ? byId.get(draft.sourceId) : null;

  const resetDraft = () => setDraft({ sourceId: null, steps: [] });
  const toggleDrawing = () => {
    setDrawing((value) => !value);
    resetDraft();
  };
  const handleMarkerClick = (node) => {
    if (!drawing || readOnly) return;
    if (!draft.sourceId) {
      setDraft({ sourceId: node.id, steps: [] });
      return;
    }
    if (node.id === draft.sourceId) return;
    onCreateRoute?.({ sourceId: draft.sourceId, targetId: node.id, steps: draft.steps });
    setDrawing(false);
    resetDraft();
  };
  const handleMapClick = ([lng, lat], event) => {
    if (!drawing || !draft.sourceId) return;
    const kind = event.originalEvent?.shiftKey ? "bend" : "junction";
    setDraft((value) => ({ ...value, steps: [...value.steps, { lat, lng, kind }] }));
  };

  const located = nodes.filter(valid);
  // Frame the network when the set of nodes changes, not when one is dragged.
  const fitKey = located.map((n) => n.id).join("|");
  const lines = useMemo(() => {
    const out = edges
      .filter((edge) => edge.positions.length >= 2)
      .map((edge) => ({ id: edge.id, coordinates: edge.positions.map(([lat, lng]) => [lng, lat]), color: themeColors.acc, width: 4, opacity: 0.78, tooltip: edge.name || edge.id }));
    if (source) {
      out.push({ id: "__draft", coordinates: [[source.lng, source.lat], ...draft.steps.map((s) => [s.lng, s.lat])], color: themeColors.warn, width: 3, opacity: 1, dashed: true });
    }
    return out;
  }, [edges, source, draft.steps, themeColors.acc, themeColors.warn]);

  return (
    <div className="ncm-root" role="region" aria-label="Geographic network map">
      <div className="ncm-toolbar">
        <div>
          <strong>Geographic network</strong>
          <span>{status?.message || "Set two geo anchors to enable the map"}</span>
        </div>
        {!readOnly && (
          <button type="button" className={drawing ? "ncm-active" : ""} disabled={!status?.ok} onClick={toggleDrawing}>
            {drawing ? "Cancel route" : "Draw route"}
          </button>
        )}
      </div>
      {drawing && (
        <div className="ncm-hint">
          {draft.sourceId
            ? "Click for a junction, Shift+click for a bend, then click the target asset."
            : "Click the source asset."}
          {draft.steps.length > 0 && <button type="button" onClick={() => setDraft((value) => ({ ...value, steps: value.steps.slice(0, -1) }))}>Undo point</button>}
        </div>
      )}
      {!status?.ok ? (
        <div className="ncm-empty">At least two valid geo anchors are required before geographic positions can be calculated.</div>
      ) : (
        <WdMap
          storageKey="network-map"
          className="ncm-map"
          fit={located.map((n) => [n.lng, n.lat])}
          fitKey={fitKey}
          fitSingleZoom={12}
          fitMaxZoom={14}
          fitPadding={36}
          lines={lines}
          onClick={handleMapClick}
          cursor={drawing && draft.sourceId ? "crosshair" : undefined}
          ariaLabel="Network on the map"
        >
          {located.map((node) => {
            const label = `${node.label || node.name || node.id}${node.isAnchor ? " (geo anchor)" : ""}`;
            return (
              <WdMarker
                key={node.id}
                lngLat={[node.lng, node.lat]}
                title={label}
                draggable={!readOnly && !drawing}
                onClick={drawing ? () => handleMarkerClick(node) : undefined}
                onDragEnd={([lng, lat]) => onMoveNode?.(node.id, { lat, lng })}
                tooltip={<span>{node.name || node.id}{node.isAnchor ? " · anchor" : ""}</span>}
              >
                <span className={`ncm-marker${node.isAnchor ? " ncm-marker--anchor" : ""}`} style={{ "--ncm-color": ENTITY_TYPE_COLORS[node.type] || "#8aa5b8" }} />
              </WdMarker>
            );
          })}
        </WdMap>
      )}
    </div>
  );
}
