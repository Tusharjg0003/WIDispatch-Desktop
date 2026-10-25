import React, { useState } from "react";
import FloatingPanel from "../../components/FloatingPanel";
import { Field } from "../../components/AssetFormControls";
import { lineDisplayName } from "../../lib/transmissionLines";

// Shown before the pipe form when a new pipe (Pipe tool, Draw Route or a map
// route) starts on a node that already has pipes on a transmission line: the
// new pipe either continues that line or starts a branch of it. A node on
// several lines gets a picker. Cancel stops the drawing.
export default function LineRelationModal({ lines, onAnswer, onCancel }) {
  const [lineId, setLineId] = useState(lines[0]?.id || "");
  const line = lines.find((item) => item.id === lineId) || lines[0];
  const name = lineDisplayName(line);

  return (
    <FloatingPanel title="Branch or continue?" onClose={onCancel} storageKey="canvas-form" className="nb-pipe-modal">
      <div className="af__body">
        <p className="af__hint">
          {lines.length > 1
            ? "This node is on more than one transmission line. Pick the line, then choose whether the new pipe continues it or branches off it."
            : <>This node is on <strong>{name}</strong>. Does the new pipe continue that line or branch off it?</>}
        </p>
        {lines.length > 1 && (
          <div className="af__grid">
            <Field label="Transmission Line">
              <select value={lineId} onChange={(e) => setLineId(e.target.value)} autoFocus>
                {lines.map((item) => (
                  <option key={item.id} value={item.id}>
                    {lineDisplayName(item)}{item.isBranch ? " (branch)" : ""}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <div className="af__footer">
          <button type="button" className="af__btn af__btn--ghost" onClick={onCancel}>Cancel</button>
          <button type="button" className="af__btn af__btn--ghost" onClick={() => onAnswer(line, "branch")}>
            Branch line
          </button>
          <button
            type="button"
            className="af__btn af__btn--primary"
            onClick={() => onAnswer(line, "continuation")}
            autoFocus={lines.length === 1}
          >
            Continue {name}
          </button>
        </div>
      </div>
    </FloatingPanel>
  );
}
