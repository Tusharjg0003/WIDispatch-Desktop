import React from "react";
import { makeEntitySymbol, statusBorderColor } from "../../cytoscape/entitySymbol";

// An asset on a map: the same symbol the network canvas draws for its type
// (type icon + colour in a tinted disc, from entitySymbol.js), ringed in its
// lifecycle colour, so an asset looks identical on every map, the canvas, the
// library and the legend. Styled by components/AssetMapView.css.
const symbols = new Map();
const symbolFor = (category) => {
  if (!symbols.has(category)) symbols.set(category, makeEntitySymbol({ type: category, symbolShape: "circle" }));
  return symbols.get(category);
};

export default function AssetSymbol({ category, status, size = 30 }) {
  return (
    <span className="asset-map-marker" style={{ width: size, height: size }}>
      <span className="asset-map-marker__ring" style={{ "--ring": statusBorderColor(status) }}>
        <img src={symbolFor(category)} alt="" draggable="false" />
      </span>
    </span>
  );
}
