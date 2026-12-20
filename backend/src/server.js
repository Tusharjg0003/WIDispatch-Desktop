import express from "express";
import cors from "cors";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSummary, buildRecords, DOMAINS } from "./metrics.js";
import { buildTransmission } from "./transmission.js";
import { buildQuality } from "./quality.js";
import { buildEconomics, getEconomicsPlantBundle } from "./economics.js";
import { listAssets, createAsset, getAssetById, updateAsset, deleteAsset } from "./assetRegistry.js";
import { registrySyncStatus, startAssetRegistrySync, syncAssets, syncsCompany } from "./assetRegistrySync.js";
import { registrySyncTrigger as sharedRegistrySyncTrigger, registryWebhookHandler } from "./assetRegistryWebhook.js";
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
import { login, logout, readSessionToken, requireUser, SESSION_COOKIE, sessionCookieOptions } from "./auth.js";
import { clearAuditLogs, listAuditLogs } from "./auditLog.js";
import { conflict, forbidden, unauthorized } from "./httpErrors.js";
import { canClearAuditLogs, canCreateAsset, canManageAssetRegistry, canManageSystems, canViewAuditLogs, hasManagerAccess } from "./rbac.js";

const PORT = Number(process.env.PORT ?? 4000);
const DEV_ORIGINS = ["http://localhost:5173"];

export function corsOrigins(env = process.env) {
  const configured = String(env.CORS_ORIGINS || "").split(",").map((origin) => origin.trim()).filter(Boolean);
  if (configured.length) return configured;
  return env.NODE_ENV === "production" ? [] : DEV_ORIGINS;
}

// What each route demands beyond a session. Scope is enforced in the service,
// where the record is known; `signed-in` means exactly that plus service scope.
const ACCESS = {
  public: null,
  "signed-in": () => true,
  manager: hasManagerAccess,
  "manage-systems": canManageSystems,
  "manage-assets": canManageAssetRegistry,
  "create-assets": canCreateAsset,
  "view-audit": canViewAuditLogs,
  "clear-audit": canClearAuditLogs,
};

/** createApp({ registrySyncTrigger }) — overrides the webhook's sync trigger (tests only). */
export function createApp({ registrySyncTrigger } = {}) {
  const app = express();
  /** Every route with its access level; a test compares this with the expected list. */
  const manifest = [];

  // Declares a route with its required access. An error with a statusCode is
  // meant for the client; anything else stays in the log.
  const route = (method, routePath, access, fallback, handler) => {
    manifest.push({ method: method.toUpperCase(), path: routePath, access });
    const allowed = ACCESS[access];
    app[method](routePath, async (req, res) => {
      try {
        if (allowed && !allowed(req.ctx.user)) throw forbidden();
        await handler(req, res);
      } catch (err) {
        if (!err.statusCode || err.statusCode >= 500) console.error(`${method} ${routePath}: ${fallback}:`, err);
        res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : fallback });
      }
    });
  };

  app.use(cors({
    origin: (origin, done) => done(null, !origin || corsOrigins().includes(origin)),
    credentials: true,
  }));
  // The Asset Registry's webhook (assetRegistryWebhook.js): signed with a shared
  // secret, so it is public and needs the raw body, before the JSON parser.
  manifest.push({ method: "POST", path: "/api/hooks/registry", access: "public" });
  app.post("/api/hooks/registry", express.raw({ type: "*/*", limit: "1mb" }),
    registryWebhookHandler(registrySyncTrigger ? { trigger: registrySyncTrigger } : undefined));

  app.use(express.json());

  // Self-hosted street map tiles (every map in the app): a PMTiles file read by the
  // browser with HTTP range requests. Map data only, so it stays public. Kept outside
  // the repository (it is several hundred MB); see docs/local-street-tiles.md.
  const TILES_DIR = process.env.TILES_DIR || path.join(os.homedir(), "WIDispatchData", "tiles");
  app.use("/tiles", express.static(TILES_DIR, { acceptRanges: true, maxAge: "7d", fallthrough: false, index: false }));

  // ── Public ─────────────────────────────────────────────────────────────────
  route("get", "/api/health", "public", "Health check failed", (_req, res) => res.json({ ok: true }));

  route("post", "/api/auth/login", "public", "Failed to sign in", async (req, res) => {
    const result = await login(req.body?.email, req.body?.password);
    if (!result) throw unauthorized("Invalid email or password");
    res.cookie(SESSION_COOKIE, result.token, sessionCookieOptions());
    res.json({ user: result.user });
  });

  // Everything declared below needs a session, including routes added later.
  app.use("/api", requireUser);

  route("post", "/api/auth/logout", "signed-in", "Failed to sign out", async (req, res) => {
    await logout(readSessionToken(req));
    const { maxAge, ...options } = sessionCookieOptions();
    res.clearCookie(SESSION_COOKIE, options);
    res.status(204).end();
  });

  route("get", "/api/auth/me", "signed-in", "Failed to load the session", (req, res) => res.json({ user: req.ctx.user }));

  // ── Audit logs ─────────────────────────────────────────────────────────────
  route("get", "/api/audit-logs", "view-audit", "Failed to list audit logs", async (req, res) => {
    res.json(await listAuditLogs(req.ctx, { limit: parseLimit(req.query.limit, { fallback: 200, max: 1000 }) }));
  });

  route("delete", "/api/audit-logs", "clear-audit", "Failed to clear audit logs", async (req, res) => {
    res.json(await clearAuditLogs(req.ctx));
  });

  // ── Overview ───────────────────────────────────────────────────────────────
  route("get", "/api/operations/overview", "signed-in", "Failed to build operations overview", async (req, res) => {
    res.json(await getOperationsOverview(req.ctx, { date: req.query.date }));
  });

  route("get", "/api/search", "signed-in", "Failed to search the workspace", async (req, res) => {
    res.json(await searchWorkspace(req.ctx, { q: req.query.q, types: req.query.types, limit: req.query.limit }));
  });

  // Throws a 400 for a malformed or reversed date range.
  function filtersFrom(req) {
    const { from, to, plant } = req.query;
    return { ...parseDateRange({ from, to }), plant: plant || undefined };
  }

  // Shared routes for every metric domain (production, demand).
  for (const domain of Object.keys(DOMAINS)) {
    route("get", `/api/${domain}/summary`, "signed-in", `Failed to build ${domain} summary`, async (req, res) => {
      res.json(await buildSummary(req.ctx, domain, filtersFrom(req)));
    });

    route("get", `/api/${domain}/records`, "signed-in", `Failed to fetch ${domain} records`, async (req, res) => {
      res.json(await buildRecords(req.ctx, domain, filtersFrom(req)));
    });
  }

  route("get", "/api/transmission/summary", "signed-in", "Failed to build transmission summary", async (req, res) => {
    res.json(await buildTransmission(req.ctx, filtersFrom(req)));
  });

  // ── Transmission systems and lines ─────────────────────────────────────────
  route("get", "/api/transmission-systems", "signed-in", "Failed to list transmission systems", async (req, res) => {
    res.json(await listTransmissionSystems(req.ctx));
  });

  route("post", "/api/transmission-systems", "manage-systems", "Failed to create transmission system", async (req, res) => {
    res.status(201).json(await createTransmissionSystem(req.ctx, req.body || {}));
  });

  route("get", "/api/transmission-systems/library", "signed-in", "Failed to list transmission system library", async (req, res) => {
    res.json(await listTransmissionSystemLibrary(req.ctx));
  });

  route("get", "/api/transmission-systems/:id/network", "signed-in", "Failed to fetch transmission system network", async (req, res) => {
    res.json(await getTransmissionSystemNetwork(req.ctx, req.params.id));
  });

  route("get", "/api/transmission-lines", "signed-in", "Failed to list transmission lines", async (req, res) => {
    res.json(await listTransmissionLines(req.ctx));
  });

  route("post", "/api/transmission-lines", "signed-in", "Failed to create transmission line", async (req, res) => {
    res.status(201).json(await createTransmissionLine(req.ctx, req.body || {}));
  });

  route("delete", "/api/transmission-lines/:id", "manager", "Failed to delete transmission line", async (req, res) => {
    // ?onlyIfEmpty=1 (Isolation panel): refuse with 409 instead of scrubbing
    // the line out of saved pipes and un-parenting its branches.
    const remove = req.query.onlyIfEmpty ? deleteEmptyTransmissionLine : deleteTransmissionLine;
    res.json(await remove(req.ctx, req.params.id));
  });

  // ── Quality and economics ──────────────────────────────────────────────────
  route("get", "/api/quality", "signed-in", "Failed to fetch quality records", async (req, res) => {
    res.json(await buildQuality(req.ctx, filtersFrom(req)));
  });

  route("get", "/api/economics", "signed-in", "Failed to build economics summary", async (req, res) => {
    res.json(await buildEconomics(req.ctx, filtersFrom(req)));
  });

  route("get", "/api/economics/plant/:id/bundle", "signed-in", "Failed to fetch plant financials", async (req, res) => {
    res.json(await getEconomicsPlantBundle(req.ctx, req.params.id));
  });

  // ── Asset registry ─────────────────────────────────────────────────────────
  route("get", "/api/assets", "signed-in", "Failed to list assets", async (req, res) => {
    const { category, status, region, q } = req.query;
    const limit = parseLimit(req.query.limit, { fallback: 300, max: 5000 });
    const library = req.query.library === "true";
    res.json(await listAssets(req.ctx, { category, status, region, q, limit, library }));
  });

  // Assets from the Asset Registry (source "registry") are read-only here; the
  // pull runs hourly and on the registry's webhook, and a manager can run it now.
  route("get", "/api/assets/registry-sync", "signed-in", "Failed to load the Asset Registry sync status", async (req, res) => {
    res.json(await registrySyncStatus({ db: req.ctx.db, company: req.ctx.user.company, detailed: hasManagerAccess(req.ctx.user) }));
  });

  route("post", "/api/assets/registry-sync", "manager", "Failed to pull assets from the Asset Registry", async (req, res) => {
    if (!syncsCompany(req.ctx.user.company)) throw conflict("This server doesn't pull your company's assets from the Asset Registry");
    let counts;
    try {
      counts = await syncAssets({ db: req.ctx.db });
    } catch (err) {
      // The registry being down or refusing the key is worth telling the user.
      const e = new Error(err.message);
      e.statusCode = 502;
      throw e;
    }
    if (counts.skipped) throw conflict("A pull from the Asset Registry is already running; try again in a moment");
    res.json({ ...counts, status: await registrySyncStatus({ db: req.ctx.db, company: req.ctx.user.company, detailed: true }) });
  });

  route("get", "/api/assets/:id", "signed-in", "Failed to load asset", async (req, res) => {
    const asset = await getAssetById(req.ctx, req.params.id);
    if (!asset) return res.status(404).json({ error: "Asset not found" });
    res.json(asset);
  });

  route("post", "/api/assets", "create-assets", "Failed to create asset", async (req, res) => {
    const { category, ...body } = req.body || {};
    res.status(201).json(await createAsset(req.ctx, category, body));
  });

  route("put", "/api/assets/:id", "manager", "Failed to update asset", async (req, res) => {
    const { category, id, ...patch } = req.body || {};
    const updated = await updateAsset(req.ctx, req.params.id, patch);
    if (!updated) return res.status(404).json({ error: "Asset not found" });
    res.json(updated);
  });

  route("delete", "/api/assets/:id", "manage-assets", "Failed to delete asset", async (req, res) => {
    const deleted = await deleteAsset(req.ctx, req.params.id);
    if (!deleted) return res.status(404).json({ error: "Asset not found" });
    res.status(204).end();
  });

  // ── Network Builder: saved canvas graphs ───────────────────────────────────
  route("get", "/api/networks", "signed-in", "Failed to list networks", async (req, res) => {
    res.json(await listNetworks(req.ctx));
  });

  route("get", "/api/networks/:id", "signed-in", "Failed to fetch network", async (req, res) => {
    res.json(await getNetwork(req.ctx, req.params.id));
  });

  route("post", "/api/networks", "signed-in", "Failed to create network", async (req, res) => {
    res.status(201).json(await createNetwork(req.ctx, req.body || {}));
  });

  route("put", "/api/networks/:id", "signed-in", "Failed to update network", async (req, res) => {
    res.json(await updateNetwork(req.ctx, req.params.id, req.body || {}));
  });

  route("delete", "/api/networks/:id", "manager", "Failed to delete network", async (req, res) => {
    await deleteNetwork(req.ctx, req.params.id);
    res.status(204).end();
  });

  // ── Asset lists and bundles ────────────────────────────────────────────────
  route("get", "/api/production/plants", "signed-in", "Failed to list production plants", async (req, res) => {
    res.json(await listProductionPlants(req.ctx));
  });

  route("get", "/api/transmission/pump-stations", "signed-in", "Failed to list pump stations", async (req, res) => {
    res.json(await listPumpStations(req.ctx));
  });

  route("get", "/api/production/plant/:id/bundle", "signed-in", "Failed to fetch plant bundle", async (req, res) => {
    res.json(await getPlantBundle(req.ctx, req.params.id));
  });

  route("get", "/api/transmission/pump-station/:id/bundle", "signed-in", "Failed to fetch pump station bundle", async (req, res) => {
    res.json(await getPumpStationBundle(req.ctx, req.params.id));
  });

  route("get", "/api/demand/city-gates", "signed-in", "Failed to list city gates", async (req, res) => {
    res.json(await listCityGates(req.ctx));
  });

  route("get", "/api/demand/city-gate/:id/bundle", "signed-in", "Failed to load city gate bundle", async (req, res) => {
    res.json(await getCityGateBundle(req.ctx, req.params.id));
  });

  route("patch", "/api/demand/:recordId/desktop-approval", "manager", "Failed to update desktop approval", async (req, res) => {
    res.json(await updateDemandDesktopApproval(req.ctx, req.params.recordId, req.body?.status));
  });

  route("get", "/api/production/outages/recent", "signed-in", "Failed to fetch recent outages", async (req, res) => {
    res.json(await listRecentOutages(req.ctx, { since: req.query.since, limit: req.query.limit }));
  });

  route("patch", "/api/production/maintenance/:recordId/desktop-approval", "manager", "Failed to update desktop approval", async (req, res) => {
    res.json(await updateMaintenanceDesktopApproval(req.ctx, req.params.recordId, req.body?.status));
  });

  // ── Simulation Config: saved dispatch configurations and their runs ────────
  route("get", "/api/simulation-configs", "signed-in", "Failed to list simulation configurations", async (req, res) => {
    res.json(await listSimulationConfigs(req.ctx));
  });

  route("get", "/api/simulation-configs/:id", "signed-in", "Failed to fetch simulation configuration", async (req, res) => {
    res.json(await getSimulationConfig(req.ctx, req.params.id));
  });

  route("post", "/api/simulation-configs", "signed-in", "Failed to create simulation configuration", async (req, res) => {
    res.status(201).json(await createSimulationConfig(req.ctx, req.body || {}));
  });

  route("put", "/api/simulation-configs/:id", "signed-in", "Failed to update simulation configuration", async (req, res) => {
    res.json(await updateSimulationConfig(req.ctx, req.params.id, req.body || {}));
  });

  route("delete", "/api/simulation-configs/:id", "signed-in", "Failed to delete simulation configuration", async (req, res) => {
    await deleteSimulationConfig(req.ctx, req.params.id);
    res.status(204).end();
  });

  route("post", "/api/simulation-configs/:id/run", "signed-in", "Failed to run simulation", async (req, res) => {
    res.json(await runSimulationConfig(req.ctx, req.params.id, req.body || {}));
  });

  route("get", "/api/dispatch-plans/:id", "signed-in", "Failed to fetch dispatch plan", async (req, res) => {
    res.json(await getDispatchPlan(req.ctx, req.params.id));
  });

  route("put", "/api/dispatch-plans/:id/decisions", "signed-in", "Failed to update dispatch decisions", async (req, res) => {
    res.json(await updateDispatchPlanDecisions(req.ctx, req.params.id, req.body || {}));
  });

  route("post", "/api/dispatch-plans/:id/publish", "manager", "Failed to publish dispatch plan", async (req, res) => {
    res.json(await publishDispatchPlan(req.ctx, req.params.id));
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
    if (err.statusCode === 401) return res.status(401).json({ error: err.message });
    console.error("unhandled API error:", err);
    res.status(err.statusCode || err.status || 500).json({ error: err.expose ? err.message : "Internal server error" });
  });

  return { app, manifest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app } = createApp();
  let registrySync = { stop: async () => {} };
  const server = app.listen(PORT, () => {
    console.log(`WIDispatch API listening on http://localhost:${PORT}`);
    // Pulls assets from the Asset Registry on a timer, when it is configured.
    registrySync = startAssetRegistrySync();
  });
  const shutdown = async () => {
    server.close();
    try { await registrySync.stop(); } catch (err) { console.error("stopping the asset registry sync:", err.message); }
    try { await sharedRegistrySyncTrigger().stop(); } catch (err) { console.error("stopping the asset registry webhook sync:", err.message); }
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
