import React, { useEffect, useState } from "react";
import { ArrowLeft, Factory } from "lucide-react";
import { ENTITY_TYPE_COLORS } from "../cytoscape/buildCyStyle";
import { fetchPlantBundle } from "../api/production";
import { StatusBadge } from "../components/ui/WorkspacePrimitives";
import PlantOverview from "../components/production/PlantOverview";
import ProductionInputTable from "../components/production/ProductionInputTable";
import QualityRecordList from "../components/production/QualityRecordList";
import MaintenanceRecordList from "../components/production/MaintenanceRecordList";
import OutageRecordList from "../components/production/OutageRecordList";
import EnergyRecordList from "../components/production/EnergyRecordList";
import "./ProductionPlantDetail.css";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "production", label: "Production" },
  { key: "quality", label: "Quality" },
  { key: "maintenance", label: "Maintenance" },
  { key: "outages", label: "Outages" },
  { key: "energy", label: "Energy" },
];
export default function ProductionPlantDetail({
  plantId,
  subTab = "overview",
  onSubTabChange,
  onPlantLoaded,
  onBack,
}) {
  const [bundle, setBundle] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setBundle(null);
    fetchPlantBundle(plantId)
      .then((b) => {
        if (!alive) return;
        setBundle(b);
        setLoading(false);
        // The plant record is the authority on its own name, so a tab restored
        // with a stale title corrects itself here.
        if (b?.plant?.name) onPlantLoaded?.(b.plant);
      })
      .catch((e) => { if (alive) { setError(e.message); setLoading(false); } });
    return () => { alive = false; };
  }, [plantId, onPlantLoaded]);

  const plant = bundle?.plant;

  return (
    <div className="ppd">
      <header className="ppd__identity" style={{ "--ppd-colour": ENTITY_TYPE_COLORS.plant }}>
        {onBack && (
          <button type="button" className="ppd__back" onClick={onBack} title="Back to Plants" aria-label="Back to Plants">
            <ArrowLeft size={16} />
          </button>
        )}
        <span className="ppd__icon" aria-hidden="true"><Factory size={18} /></span>
        <h1 className="ppd__name">{plant?.name || plantId}</h1>
        {plant?.status && <StatusBadge status={plant.status} />}
        {plant?.external_id && <span className="ppd__extid mono">{plant.external_id}</span>}
        <span className="ppd__meta">{[plant?.asset_type, plant?.entity, [plant?.region, plant?.city].filter(Boolean).join(" / ")].filter(Boolean).join(" · ")}</span>
      </header>

      {loading && <div className="ppd__state">Loading plant…</div>}
      {error && <div className="ppd__state ppd__state--err">Failed to load plant: {error}</div>}

      {!loading && !error && bundle && (
        <>
          <div className="ppd__tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={subTab === t.key}
                className={`ppd__tab ${subTab === t.key ? "ppd__tab--active" : ""}`}
                onClick={() => onSubTabChange?.(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="ppd__tabpanel">
            {subTab === "overview" && <PlantOverview plant={plant} plantId={plantId} bundle={bundle} />}
            {subTab === "production" && <ProductionInputTable plant={plant} plantId={plantId} bundle={bundle} />}
            {subTab === "quality" && <QualityRecordList plantId={plantId} bundle={bundle} />}
            {subTab === "maintenance" && <MaintenanceRecordList plantId={plantId} bundle={bundle} />}
            {subTab === "outages" && <OutageRecordList plantId={plantId} bundle={bundle} />}
            {subTab === "energy" && <EnergyRecordList assetId={plantId} bundle={bundle} />}
          </div>
        </>
      )}
    </div>
  );
}
