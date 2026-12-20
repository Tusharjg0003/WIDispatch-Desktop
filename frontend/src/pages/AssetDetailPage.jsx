import React, { useEffect, useMemo, useState } from "react";
import { confirmDialog } from "../components/dialog/appDialog";
import { useParams, useNavigate } from "react-router-dom";
import { Archive, ArrowLeft, CircleDot, Cylinder, Droplets, Edit2, Factory, MapPinned, Trash2 } from "lucide-react";
import WdMap, { WdMarker } from "../components/map/WdMap";
import AssetSymbol from "../components/map/AssetSymbol";
import { deleteAsset, fetchAsset } from "../api/metrics";
import { useAuth } from "../contexts/AuthContext";
import { canEditAsset, canManageAssetRegistry } from "../lib/rbac";
import { isRegistryAsset } from "../lib/assetSource";
import { useAssetRegistrySync } from "../lib/useAssetRegistrySync";
import AssetSourceBadge from "../components/AssetSourceBadge";
import AssetDetailFields, { DetailCard, formatDate } from "../components/AssetDetailFields";
import WorkspaceHeader, { WorkspaceHeaderButton } from "../components/WorkspaceHeader";
import { ENTITY_TYPE_COLORS } from "../cytoscape/buildCyStyle";
import "../components/AssetMapView.css";
import "./AssetDetailPage.css";

// Same icon per category as the registry, the canvas and the legend.
const CATEGORY_ICONS = { plant: Factory, pump: Droplets, tank: Cylinder, handover_point: MapPinned };
const CATEGORY_NAME = { plant: "Plant", pump: "Pump station", tank: "Tank", handover_point: "City gate" };
const STATUS_PILL = { operational: "ok", maintenance: "warn", under_construction: "acc", planned: "acc", decommissioned: "err" };
const headlineCapacity = (asset) => {
  const spec = asset.specifications || {};
  if (asset.category === "tank") {
    const v = Number(spec.total_capacity_m3);
    return Number.isFinite(v) && v > 0 ? `${v.toLocaleString()} m³` : null;
  }
  const v = Number(spec.design_capacity ?? spec.contracted_capacity ?? spec.maximum_capacity);
  return Number.isFinite(v) && v > 0 ? `${v.toLocaleString()} m³/day` : null;
};
const formatDateTime = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

const CATEGORY_LABEL = { plant: "Plants", pump: "Pump Stations", handover_point: "Handover Points" };
const STATUS_TONE = {
  operational: "green",
  maintenance: "amber",
  under_construction: "blue",
  planned: "blue",
  decommissioned: "red",
};
const statusLabel = (s) => s?.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const validCoord = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

const isProductionAsset = (asset) => {
  if (!asset || asset.category !== "plant") return false;
  const spec = asset.specifications || {};
  const plantCategory = String(spec.plant_category || "").toLowerCase();
  const plantType = String(spec.plant_type || "").toLowerCase();
  const assetType = String(asset.asset_type || "").toLowerCase();
  if (plantCategory === "treatment" || assetType.includes("treatment")) return false;
  if (plantCategory) return true;
  return /desalination|purification|production/.test(`${plantType} ${assetType}`);
};

function ProductionPlaceholder({ bars }) {
  return (
    <div className="production-chart-placeholder">
      <div className="production-chart-placeholder__skeleton" aria-hidden="true">
        {bars.map((height, index) => (
          <span key={index} style={{ "--bar-height": `${height}%` }} />
        ))}
      </div>
      <div className="production-chart-placeholder__content">
        <p className="production-chart-placeholder__title">No production history</p>
        <p className="production-chart-placeholder__hint">Historical output will appear here when records are available.</p>
      </div>
    </div>
  );
}

/** Route wrapper (kept for direct use); the registry renders AssetDetailView inside its tabs. */
export default function AssetDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <AssetDetailView
      assetId={id}
      onBack={() => navigate("/asset-registry")}
      onEdit={(asset) => navigate(`/asset-registry/edit/${encodeURIComponent(asset.id)}`)}
      onDeleted={() => navigate("/asset-registry")}
    />
  );
}

/**
 * One asset's view page, driven by props so the Asset Registry can show it in
 * a tab: Back closes the tab, Edit switches it to the form, Delete closes it.
 */
export function AssetDetailView({ assetId: id, onBack, onEdit, onDeleted, onLoaded, reloadKey = 0 }) {
  const { user } = useAuth();
  const { managed } = useAssetRegistrySync();
  const [asset, setAsset] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);

  const productionBars = useMemo(() => {
    const cap = Number(asset?.specifications?.design_capacity) || Number(asset?.specifications?.maximum_capacity) || 100;
    return Array.from({ length: 12 }, (_, index) => {
      const wave = 52 + Math.sin((index + 1) * 0.72) * 19;
      const scale = Math.min(1.16, Math.max(0.84, cap / Math.max(cap, 100)));
      return Math.max(18, Math.min(88, Math.round(wave * scale)));
    });
  }, [asset?.specifications?.design_capacity, asset?.specifications?.maximum_capacity]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchAsset(id)
      .then((d) => {
        if (cancelled) return;
        setAsset(d);
        onLoaded?.(d);
      })
      .catch((e) => !cancelled && setError(e.message || "Couldn't load asset"))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, reloadKey]);

  if (loading) {
    return (
      <div className="asset-detail-page">
        <div className="metric__notice">Loading asset…</div>
      </div>
    );
  }

  if (error || !asset) {
    return (
      <div className="asset-detail-page">
        <div className="metric__notice metric__notice--error">{error || "Asset not found"}</div>
      </div>
    );
  }

  const latitude = Number(asset.latitude);
  const longitude = Number(asset.longitude);
  const hasLocation = validCoord(latitude, longitude);
  const categoryLabel = CATEGORY_LABEL[asset.category] || asset.category;
  const showProduction = isProductionAsset(asset);
  const SummaryIcon = CATEGORY_ICONS[asset.category] || CircleDot;

  const handleDelete = async () => {
    if (deleting) return;
    const label = asset.name || asset.id;
    const sure = await confirmDialog({ title: `Delete "${label}"?`, message: "The asset is removed from the registry. This can't be undone.", confirmLabel: "Delete asset", tone: "danger" });
    if (!sure) return;
    setDeleting(true);
    setActionError(null);
    try {
      await deleteAsset(asset.id);
      onDeleted?.(asset);
    } catch (e) {
      setActionError(e.message || "Couldn't delete asset");
    } finally {
      setDeleting(false);
    }
  };

  // Registry assets are read-only here: the API refuses edits and deletes.
  const fromRegistry = isRegistryAsset(asset);

  return (
    <div className="asset-detail-page ad-page">
      <WorkspaceHeader
        title={asset.name || asset.id}
        subtitle={fromRegistry ? `Asset Registry / ${categoryLabel} · managed in the Asset Registry` : `Asset Registry / ${categoryLabel}`}
        icon={Archive}
        status={statusLabel(asset.status)}
        statusTone={STATUS_TONE[asset.status] || "default"}
        actions={(
          <>
            <WorkspaceHeaderButton icon={ArrowLeft} onClick={() => onBack?.()} title="Back to all assets">
              Back
            </WorkspaceHeaderButton>
            {!fromRegistry && canEditAsset(user, asset.systemIds) && (
              <WorkspaceHeaderButton icon={Edit2} onClick={() => onEdit?.(asset)} title="Edit asset">
                Edit
              </WorkspaceHeaderButton>
            )}
            {!fromRegistry && canManageAssetRegistry(user) && (
              <WorkspaceHeaderButton icon={Trash2} tone="danger" onClick={handleDelete} disabled={deleting} title="Delete asset">
                {deleting ? "Deleting..." : "Delete"}
              </WorkspaceHeaderButton>
            )}
          </>
        )}
      />

      {actionError && <div className="metric__notice metric__notice--error">{actionError}</div>}

      {/* Summary: who / what / state at a glance. */}
      <section className="ad-summary" style={{ "--ad-colour": ENTITY_TYPE_COLORS[asset.category] || "var(--acc)" }}>
        <span className="ad-summary__icon" aria-hidden="true"><SummaryIcon size={22} /></span>
        <div className="ad-summary__titles">
          <span className="ad-summary__eyebrow">
            {CATEGORY_NAME[asset.category] || categoryLabel}
            {asset.asset_type ? ` · ${asset.asset_type}` : ""}
          </span>
          <h2 className="ad-summary__name">{asset.name || asset.id}</h2>
          <div className="ad-summary__meta">
            <span className={`ad-pill ad-pill--${STATUS_PILL[asset.status] || "off"}`}>{statusLabel(asset.status) || "No status"}</span>
            <span className="ad-mono ad-summary__id">{asset.generated_id || asset.id}</span>
            {(fromRegistry || managed) && <AssetSourceBadge source={asset.source} />}
          </div>
        </div>
        <dl className="ad-facts">
          {[
            ["Capacity", headlineCapacity(asset)],
            ["Region", asset.region],
            ["Commissioned", formatDate(asset.commissioning_date)],
          ].map(([label, value]) => (
            <div key={label} className="ad-fact">
              <dt>{label}</dt>
              <dd>{value || <span className="ad-empty">—</span>}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="ad-layout">
        <div className="ad-main">
          <AssetDetailFields asset={asset} />
        </div>

        <aside className="ad-side">
          <DetailCard title="Location">
            {hasLocation ? (
              <>
                <div className="ad-map">
                  <WdMap storageKey="asset-detail" defaultMode="satellite" center={[longitude, latitude]} zoom={10} followCenter className="ad-map__canvas" ariaLabel={`Location of ${asset.name || asset.id}`}>
                    <WdMarker
                      lngLat={[longitude, latitude]}
                      title={asset.name || asset.id}
                      popup={<>{asset.name || asset.id}<br />{latitude.toFixed(6)}, {longitude.toFixed(6)}</>}
                    >
                      <AssetSymbol category={asset.category} status={asset.status} size={34} />
                    </WdMarker>
                  </WdMap>
                </div>
                <dl className="ad-grid ad-grid--two">
                  <div className="ad-field"><dt>Latitude (Y)</dt><dd className="ad-mono">{latitude.toFixed(6)}</dd></div>
                  <div className="ad-field"><dt>Longitude (X)</dt><dd className="ad-mono">{longitude.toFixed(6)}</dd></div>
                </dl>
              </>
            ) : (
              <p className="ad-note">No coordinates recorded for this asset.</p>
            )}
          </DetailCard>

          {showProduction && (
            <DetailCard title="Production history">
              <ProductionPlaceholder bars={productionBars} />
            </DetailCard>
          )}

          <DetailCard
            title="Record"
            rows={[
              ["Generated ID", asset.generated_id || asset.id, { mono: true, full: true }],
              ["External ID", asset.external_id, { mono: true, full: true }],
              ["Created", formatDateTime(asset.created_at)],
              ["Last updated", formatDateTime(asset.updated_at)],
            ]}
          />
        </aside>
      </div>
    </div>
  );
}
