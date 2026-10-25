import express from "express";
import cors from "cors";
import os from "node:os";
import path from "node:path";
import { buildSummary, buildRecords, DOMAINS } from "./metrics.js";
import { buildTransmission } from "./transmission.js";
import { buildQuality } from "./quality.js";
import { buildEconomics, getEconomicsPlantBundle } from "./economics.js";
import { listAssets, createAsset, getAssetById, updateAsset, deleteAsset } from "./assetRegistry.js";
import {
  listTransmissionSystems, createTransmissionSystem,
  listTransmissionLines, createTransmissionLine, deleteTransmissionLine, deleteEmptyTransmissionLine,
  listTransmissionSystemLibrary, getTransmissionSystemNetwork,
} from "./transmissionRegistry.js";
import { listNetworks, getNetwork, createNetwork, updateNetwork, deleteNetwork } from "./networks.js";
import {
  listProductionPlants,
  getPlantBundle,
  updateMaintenanceDesktopApproval,
  listRecentOutages,
} from "./production.js";
import { listPumpStations, getPumpStationBundle } from "./pumpStations.js";
import { listCityGates, getCityGateBundle, updateDemandDesktopApproval } from "./demand.js";
import {
  listSimulationConfigs, getSimulationConfig, createSimulationConfig,
  updateSimulationConfig, deleteSimulationConfig, runSimulationConfig,
  getDispatchPlan, updateDispatchPlanDecisions, publishDispatchPlan,
} from "./simulationConfigs.js";
import { getOperationsOverview } from "./operations.js";
import { searchWorkspace } from "./search.js";
import { parseDateRange, parseLimit } from "./requestValidation.js";

const app = express();
const PORT = Number(process.env.PORT ?? 4000);

app.use(cors());
app.use(express.json());

// Self-hosted street map tiles (every map in the app): a PMTiles file read by the
// browser with HTTP range requests. Kept outside the repository (it is several
// hundred MB); see docs/local-street-tiles.md for how to produce it.
const TILES_DIR = process.env.TILES_DIR || path.join(os.homedir(), "WIDispatchData", "tiles");
app.use("/tiles", express.static(TILES_DIR, { acceptRanges: true, maxAge: "7d", fallthrough: false, index: false }));

app.get("/api/operations/overview", async (req, res) => {
  try {
    res.json(await getOperationsOverview({ date: req.query.date }));
  } catch (err) {
    console.error("operations overview error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to build operations overview" });
  }
});

app.get("/api/search", async (req, res) => {
  try {
    res.json(await searchWorkspace({ q: req.query.q, types: req.query.types, limit: req.query.limit }));
  } catch (err) {
    console.error("workspace search error:", err);
    res.status(500).json({ error: "Failed to search the workspace" });
  }
});

// Throws a 400 for a malformed or reversed date range.
function filtersFrom(req) {
  const { from, to, plant } = req.query;
  return { ...parseDateRange({ from, to }), plant: plant || undefined };
}

app.get("/api/health", (_req, res) => res.json({ ok: true }));

// Shared routes for every metric domain (production, demand).
for (const domain of Object.keys(DOMAINS)) {
  app.get(`/api/${domain}/summary`, async (req, res) => {
    try {
      res.json(await buildSummary(domain, filtersFrom(req)));
    } catch (err) {
      if (err.statusCode === 400) return res.status(400).json({ error: err.message });
      console.error(`${domain} summary error:`, err);
      res.status(500).json({ error: `Failed to build ${domain} summary` });
    }
  });

  app.get(`/api/${domain}/records`, async (req, res) => {
    try {
      res.json(await buildRecords(domain, filtersFrom(req)));
    } catch (err) {
      if (err.statusCode === 400) return res.status(400).json({ error: err.message });
      console.error(`${domain} records error:`, err);
      res.status(500).json({ error: `Failed to fetch ${domain} records` });
    }
  });
}

app.get("/api/transmission/summary", async (req, res) => {
  try {
    res.json(await buildTransmission(filtersFrom(req)));
  } catch (err) {
    console.error("transmission error:", err);
    res.status(500).json({ error: "Failed to build transmission summary" });
  }
});

app.get("/api/transmission-systems", async (_req, res) => {
  try {
    res.json(await listTransmissionSystems());
  } catch (err) {
    console.error("transmission systems list error:", err);
    res.status(500).json({ error: "Failed to list transmission systems" });
  }
});

app.post("/api/transmission-systems", async (req, res) => {
  try {
    const created = await createTransmissionSystem(req.body || {});
    res.status(201).json(created);
  } catch (err) {
    console.error("transmission system create error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to create transmission system" });
  }
});

app.get("/api/transmission-systems/library", async (_req, res) => {
  try {
    res.json(await listTransmissionSystemLibrary());
  } catch (err) {
    console.error("transmission system library error:", err);
    res.status(500).json({ error: "Failed to list transmission system library" });
  }
});

app.get("/api/transmission-systems/:id/network", async (req, res) => {
  try {
    res.json(await getTransmissionSystemNetwork(req.params.id));
  } catch (err) {
    console.error(`transmission system network error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to fetch transmission system network" });
  }
});

app.get("/api/transmission-lines", async (_req, res) => {
  try {
    res.json(await listTransmissionLines());
  } catch (err) {
    console.error("transmission lines list error:", err);
    res.status(500).json({ error: "Failed to list transmission lines" });
  }
});

app.post("/api/transmission-lines", async (req, res) => {
  try {
    const created = await createTransmissionLine(req.body || {});
    res.status(201).json(created);
  } catch (err) {
    console.error("transmission line create error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to create transmission line" });
  }
});

app.delete("/api/transmission-lines/:id", async (req, res) => {
  try {
    // ?onlyIfEmpty=1 (Isolation panel): refuse with 409 instead of scrubbing
    // the line out of saved pipes and un-parenting its branches.
    const remove = req.query.onlyIfEmpty ? deleteEmptyTransmissionLine : deleteTransmissionLine;
    res.json(await remove(req.params.id));
  } catch (err) {
    console.error("transmission line delete error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to delete transmission line" });
  }
});

app.get("/api/quality", async (req, res) => {
  try {
    res.json(await buildQuality(filtersFrom(req)));
  } catch (err) {
    console.error("quality error:", err);
    res.status(500).json({ error: "Failed to fetch quality records" });
  }
});

app.get("/api/economics", async (req, res) => {
  try {
    res.json(await buildEconomics(filtersFrom(req)));
  } catch (err) {
    console.error("economics error:", err);
    res.status(500).json({ error: "Failed to build economics summary" });
  }
});

app.get("/api/economics/plant/:id/bundle", async (req, res) => {
  try {
    res.json(await getEconomicsPlantBundle(req.params.id));
  } catch (err) {
    console.error(`economics plant bundle error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to fetch plant financials" });
  }
});

app.get("/api/assets", async (req, res) => {
  try {
    const { category, status, region, q } = req.query;
    const limit = parseLimit(req.query.limit, { fallback: 300, max: 5000 });
    res.json(await listAssets({ category, status, region, q, limit }));
  } catch (err) {
    if (err.statusCode === 400) return res.status(400).json({ error: err.message });
    console.error("assets list error:", err);
    res.status(500).json({ error: "Failed to list assets" });
  }
});

app.get("/api/assets/:id", async (req, res) => {
  try {
    const asset = await getAssetById(req.params.id);
    if (!asset) return res.status(404).json({ error: "Asset not found" });
    res.json(asset);
  } catch (err) {
    console.error("asset get error:", err);
    res.status(500).json({ error: "Failed to load asset" });
  }
});

app.post("/api/assets", async (req, res) => {
  try {
    const { category, ...body } = req.body || {};
    const created = await createAsset(category, body);
    res.status(201).json(created);
  } catch (err) {
    console.error("asset create error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to create asset" });
  }
});

app.put("/api/assets/:id", async (req, res) => {
  try {
    const { category, id, ...patch } = req.body || {};
    const updated = await updateAsset(req.params.id, patch);
    if (!updated) return res.status(404).json({ error: "Asset not found" });
    res.json(updated);
  } catch (err) {
    console.error("asset update error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to update asset" });
  }
});

app.delete("/api/assets/:id", async (req, res) => {
  try {
    const deleted = await deleteAsset(req.params.id);
    if (!deleted) return res.status(404).json({ error: "Asset not found" });
    res.status(204).end();
  } catch (err) {
    console.error("asset delete error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to delete asset" });
  }
});

// ── Network Builder: saved canvas graphs ─────────────────────────────────────
app.get("/api/networks", async (_req, res) => {
  try {
    res.json(await listNetworks());
  } catch (err) {
    console.error("networks list error:", err);
    res.status(500).json({ error: "Failed to list networks" });
  }
});

app.get("/api/networks/:id", async (req, res) => {
  try {
    res.json(await getNetwork(req.params.id));
  } catch (err) {
    console.error("network get error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to fetch network" });
  }
});

app.post("/api/networks", async (req, res) => {
  try {
    const created = await createNetwork(req.body || {});
    res.status(201).json(created);
  } catch (err) {
    console.error("network create error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to create network" });
  }
});

app.put("/api/networks/:id", async (req, res) => {
  try {
    res.json(await updateNetwork(req.params.id, req.body || {}));
  } catch (err) {
    console.error("network update error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to update network" });
  }
});

app.delete("/api/networks/:id", async (req, res) => {
  try {
    await deleteNetwork(req.params.id);
    res.status(204).end();
  } catch (err) {
    console.error(`network delete error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to delete network" });
  }
});

app.get("/api/production/plants", async (_req, res) => {
  try {
    res.json(await listProductionPlants());
  } catch (err) {
    console.error("production plants error:", err);
    res.status(500).json({ error: "Failed to list production plants" });
  }
});

app.get("/api/transmission/pump-stations", async (_req, res) => {
  try {
    res.json(await listPumpStations());
  } catch (err) {
    console.error("transmission pump stations error:", err);
    res.status(500).json({ error: "Failed to list pump stations" });
  }
});

app.get("/api/production/plant/:id/bundle", async (req, res) => {
  try {
    res.json(await getPlantBundle(req.params.id));
  } catch (err) {
    console.error(`production bundle error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to fetch plant bundle" });
  }
});

app.get("/api/transmission/pump-station/:id/bundle", async (req, res) => {
  try {
    res.json(await getPumpStationBundle(req.params.id));
  } catch (err) {
    console.error(`transmission pump station bundle error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to fetch pump station bundle" });
  }
});

app.get("/api/demand/city-gates", async (_req, res) => {
  try {
    res.json(await listCityGates());
  } catch (err) {
    console.error("demand city gates error:", err);
    res.status(500).json({ error: "Failed to list city gates" });
  }
});

app.get("/api/demand/city-gate/:id/bundle", async (req, res) => {
  try {
    res.json(await getCityGateBundle(req.params.id));
  } catch (err) {
    console.error(`demand city gate bundle error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to load city gate bundle" });
  }
});

app.patch("/api/demand/:recordId/desktop-approval", async (req, res) => {
  try {
    res.json(await updateDemandDesktopApproval(req.params.recordId, req.body?.status));
  } catch (err) {
    console.error(`demand desktop approval error (id=${req.params.recordId}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to update desktop approval" });
  }
});

app.get("/api/production/outages/recent", async (req, res) => {
  try {
    res.json(await listRecentOutages({ since: req.query.since, limit: req.query.limit }));
  } catch (err) {
    console.error("recent outages error:", err);
    res.status(500).json({ error: "Failed to fetch recent outages" });
  }
});

app.patch("/api/production/maintenance/:recordId/desktop-approval", async (req, res) => {
  try {
    res.json(await updateMaintenanceDesktopApproval(req.params.recordId, req.body?.status));
  } catch (err) {
    console.error(`maintenance desktop approval error (id=${req.params.recordId}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to update desktop approval" });
  }
});

// ── Simulation Config: saved dispatch configurations and their runs ──────────
app.get("/api/simulation-configs", async (_req, res) => {
  try {
    res.json(await listSimulationConfigs());
  } catch (err) {
    console.error("simulation configs list error:", err);
    res.status(500).json({ error: "Failed to list simulation configurations" });
  }
});

app.get("/api/simulation-configs/:id", async (req, res) => {
  try {
    res.json(await getSimulationConfig(req.params.id));
  } catch (err) {
    console.error(`simulation config get error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to fetch simulation configuration" });
  }
});

app.post("/api/simulation-configs", async (req, res) => {
  try {
    res.status(201).json(await createSimulationConfig(req.body || {}));
  } catch (err) {
    console.error("simulation config create error:", err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to create simulation configuration" });
  }
});

app.put("/api/simulation-configs/:id", async (req, res) => {
  try {
    res.json(await updateSimulationConfig(req.params.id, req.body || {}));
  } catch (err) {
    console.error(`simulation config update error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to update simulation configuration" });
  }
});

app.delete("/api/simulation-configs/:id", async (req, res) => {
  try {
    await deleteSimulationConfig(req.params.id);
    res.status(204).end();
  } catch (err) {
    console.error(`simulation config delete error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to delete simulation configuration" });
  }
});

app.post("/api/simulation-configs/:id/run", async (req, res) => {
  try {
    res.json(await runSimulationConfig(req.params.id, req.body || {}));
  } catch (err) {
    console.error(`simulation run error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to run simulation" });
  }
});

app.get("/api/dispatch-plans/:id", async (req, res) => {
  try {
    res.json(await getDispatchPlan(req.params.id));
  } catch (err) {
    console.error(`dispatch plan get error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to fetch dispatch plan" });
  }
});

app.put("/api/dispatch-plans/:id/decisions", async (req, res) => {
  try {
    res.json(await updateDispatchPlanDecisions(req.params.id, req.body || {}));
  } catch (err) {
    console.error(`dispatch plan decisions error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to update dispatch decisions" });
  }
});

app.post("/api/dispatch-plans/:id/publish", async (req, res) => {
  try {
    res.json(await publishDispatchPlan(req.params.id));
  } catch (err) {
    console.error(`dispatch plan publish error (id=${req.params.id}):`, err);
    res.status(err.statusCode || 500).json({ error: err.message || "Failed to publish dispatch plan" });
  }
});

// Anything else under /api is a JSON 404, not Express's HTML page.
app.use("/api", (req, res) => {
  res.status(404).json({ error: `No API route for ${req.method} ${req.originalUrl}` });
});

// A body that isn't valid JSON (or any other unhandled error) answers in JSON.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "The request body is not valid JSON" });
  }
  if (err.type === "entity.too.large") {
    return res.status(413).json({ error: "The request body is too large" });
  }
  console.error("unhandled API error:", err);
  res.status(err.statusCode || err.status || 500).json({ error: err.expose ? err.message : "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`WIDispatch API listening on http://localhost:${PORT}`);
});
