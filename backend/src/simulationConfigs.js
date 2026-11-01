// Saved simulation configurations and the dispatch plans they produce.
//
// A config is the reusable part (which network, which date range, which per-run
// overrides); a plan is one immutable run of it. Plans start as drafts and only
// touch the portal collections when explicitly published — the desktop should
// never rewrite a portal's planning numbers as a side effect of pressing Run.

import { runDispatch } from "./simulation/dispatch.js";
import { publishPlan } from "./simulation/writeback.js";
import { canManageSystems, canPublishPlan, canUseWholeNetwork } from "./rbac.js";
import { assetInScope } from "./access.js";
import { writeAudit } from "./auditLog.js";
import { badRequest, forbidden, notFound } from "./httpErrors.js";
import { networkFactsById, planNetworkId } from "./networks.js";
import { analyzeNetwork } from "./systemScope.js";

const CONFIGS = "simulationConfigs";
const PLANS = "dispatchPlans";

const CONFIG_PROJECTION = { _id: 0 };
const LIST_PROJECTION = {
  _id: 0,
  id: 1,
  name: 1,
  description: 1,
  networkId: 1,
  from: 1,
  to: 1,
  latestPlanId: 1,
  latestRunAt: 1,
  created_by: 1,
  updatedAt: 1,
};

export function validatePlanDecisions(plan) {
  for (const row of plan.maintenanceVerdicts || []) {
    const decision = row.decision ?? row.status === "approved";
    if (!decision && !String(row.operatorComment || "").trim()) {
      throw badRequest(`A comment is required to reject maintenance for ${row.assetName || row.assetId}`);
    }
  }
  for (const row of plan.demandVerdicts || []) {
    const approved = Number(row.approved);
    const required = Number(row.required);
    if (!Number.isFinite(approved) || approved < 0 || approved > required) {
      throw badRequest(`Approved volume for ${row.gateName || row.assetId} on ${row.date} must be between 0 and ${required}`);
    }
    if (approved < required && !String(row.operatorComment || "").trim()) {
      throw badRequest(`A comment is required to revise ${row.gateName || row.assetId} on ${row.date}`);
    }
  }
}

export function applyDecisionPatches(plan, body = {}) {
  const maintenancePatches = new Map((body.maintenanceVerdicts || []).map((row) => [String(row.recordId), row]));
  const demandPatches = new Map((body.demandVerdicts || []).map((row) => [`${row.assetId}:${row.date}`, row]));
  const maintenanceVerdicts = (plan.maintenanceVerdicts || []).map((row) => {
    const patch = maintenancePatches.get(String(row.recordId));
    if (!patch) return row;
    if (typeof patch.decision !== "boolean") throw badRequest("Maintenance decision must be a tick or cross");
    const operatorComment = String(patch.operatorComment || "").trim();
    if (!patch.decision && !operatorComment) throw badRequest("A comment is required for a maintenance rejection");
    return { ...row, decision: patch.decision, status: patch.decision ? "approved" : "rejected", operatorComment };
  });
  const demandVerdicts = (plan.demandVerdicts || []).map((row) => {
    const patch = demandPatches.get(`${row.assetId}:${row.date}`);
    if (!patch) return row;
    const approved = Number(patch.approved);
    const required = Number(row.required);
    if (!Number.isFinite(approved) || approved < 0 || approved > required) {
      throw badRequest(`Approved volume must be between 0 and ${required}`);
    }
    const status = approved >= required ? "approved" : approved > 0 ? "adjusted" : "shortfall";
    const operatorComment = String(patch.operatorComment || "").trim();
    if (status !== "approved" && !operatorComment) throw badRequest("A comment is required for a demand revision");
    return { ...row, approved, decision: status === "approved", status, operatorComment };
  });
  return { maintenanceVerdicts, demandVerdicts };
}

const rid = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const isIsoDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Default horizon: today plus the next 13 days, matching the 14-day window Production forecasts over. */
export function defaultRange(today = new Date()) {
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 13);
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

function normalise(body = {}, existing = {}) {
  const out = {};
  if (body.name != null) {
    const name = String(body.name).trim();
    if (!name) throw badRequest("Configuration name cannot be empty");
    out.name = name;
  }
  if (body.description != null) out.description = String(body.description);
  if (body.networkId != null) out.networkId = String(body.networkId);
  for (const field of ["from", "to"]) {
    if (body[field] != null) {
      if (!isIsoDate(body[field])) throw badRequest(`${field} must be a YYYY-MM-DD date`);
      out[field] = body[field];
    }
  }
  if (body.overrides != null) {
    if (typeof body.overrides !== "object" || Array.isArray(body.overrides)) {
      throw badRequest("overrides must be an object keyed by canvas element id");
    }
    out.overrides = body.overrides;
  }
  if (body.strategicStorageMinPct != null) {
    const value = Number(body.strategicStorageMinPct);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw badRequest("strategicStorageMinPct must be between 0 and 100");
    }
    out.strategicStorageMinPct = value;
  }

  const from = out.from ?? existing.from;
  const to = out.to ?? existing.to;
  if (from && to && from > to) throw badRequest("The from date must not be after the to date");
  return out;
}

/**
 * A config's status is its latest run's: "published" once that run has been
 * written back to the portals, otherwise "draft" (never run, or re-run since
 * the last publish).
 */
export function withPlanStatus(configs, plans = []) {
  const byId = new Map(plans.map((plan) => [plan.id, plan]));
  return configs.map((config) => {
    const plan = config.latestPlanId ? byId.get(config.latestPlanId) : null;
    return {
      ...config,
      status: plan?.status === "published" ? "published" : "draft",
      publishedAt: plan?.status === "published" ? plan.publishedAt ?? null : null,
    };
  });
}

// A config with no network is a private draft: its creator and the GM only.
function canSeeConfig(user, config, facts) {
  if (canManageSystems(user)) return true;
  if (!config.networkId) return config.created_by === user.id;
  return canUseWholeNetwork(user, facts);
}

async function assertNetworkUsable(ctx, networkId) {
  const network = await ctx.db.collection("networks").findOne({ id: networkId }, { projection: { _id: 0, nodes: 1, edges: 1 } });
  if (!network) throw notFound("Network not found");
  if (!canUseWholeNetwork(ctx.user, analyzeNetwork(network))) {
    throw forbidden("Simulation needs every system on this network in your scope");
  }
}

async function loadConfig(ctx, id) {
  const config = await ctx.db.collection(CONFIGS).findOne({ id }, { projection: CONFIG_PROJECTION });
  if (!config) throw notFound("Simulation configuration not found");
  const facts = config.networkId ? (await networkFactsById(ctx.db)).get(config.networkId) : null;
  if (!canSeeConfig(ctx.user, config, facts)) throw forbidden("You do not have access to this configuration");
  return { config, facts };
}

export async function listSimulationConfigs(ctx) {
  const { db, user } = ctx;
  const [rows, facts] = await Promise.all([
    db.collection(CONFIGS).find({}, { projection: LIST_PROJECTION }).sort({ updatedAt: -1 }).toArray(),
    networkFactsById(db),
  ]);
  const visible = rows.filter((config) => canSeeConfig(user, config, facts.get(config.networkId)));
  const planIds = visible.map((c) => c.latestPlanId).filter(Boolean);
  const plans = planIds.length
    ? await db.collection(PLANS).find({ id: { $in: planIds } }, { projection: { _id: 0, id: 1, status: 1, publishedAt: 1 } }).toArray()
    : [];
  const configs = withPlanStatus(visible, plans);
  return { configs, total: configs.length };
}

export async function getSimulationConfig(ctx, id) {
  return (await loadConfig(ctx, id)).config;
}

export async function createSimulationConfig(ctx, body = {}) {
  if (!body.name || !String(body.name).trim()) throw badRequest("Configuration name is required");
  const { db, user } = ctx;
  const now = new Date().toISOString();
  const range = defaultRange();
  const fields = normalise(body);
  if (fields.networkId) await assertNetworkUsable(ctx, fields.networkId);

  const doc = {
    id: rid("simcfg"),
    name: "",
    description: "",
    networkId: null,
    from: range.from,
    to: range.to,
    overrides: {},
    strategicStorageMinPct: 70,
    latestPlanId: null,
    latestRunAt: null,
    created_by: user.id,
    createdAt: now,
    updatedAt: now,
    ...fields,
  };

  await db.collection(CONFIGS).insertOne(doc);
  const { _id, ...clean } = doc;
  return clean;
}

export async function updateSimulationConfig(ctx, id, body = {}) {
  const { db } = ctx;
  const { config: existing } = await loadConfig(ctx, id);
  const fields = normalise(body, existing);
  if (fields.networkId) await assertNetworkUsable(ctx, fields.networkId);

  const set = { ...fields, updatedAt: new Date().toISOString() };
  const result = await db
    .collection(CONFIGS)
    .findOneAndUpdate({ id }, { $set: set }, { returnDocument: "after", projection: CONFIG_PROJECTION });

  // Driver v6 returns the doc directly; older shapes wrap it in `.value`.
  const doc = result && (result.value !== undefined ? result.value : result);
  if (!doc || !doc.id) throw notFound("Simulation configuration not found");
  return doc;
}

export async function deleteSimulationConfig(ctx, id) {
  const { config, facts } = await loadConfig(ctx, id);
  const result = await ctx.db.collection(CONFIGS).deleteOne({ id });
  if (result.deletedCount === 0) throw notFound("Simulation configuration not found");
  await writeAudit(ctx, {
    action: "simulation_config_deleted",
    targetType: "simulation_config",
    targetId: config.id,
    targetName: config.name,
    systemIds: facts?.systemIds ?? [],
  });
}

/**
 * Run a config and store the result as a draft plan. Body fields override the
 * stored config for this run only, so an operator can trial a different date
 * range without saving it.
 */
export async function runSimulationConfig(ctx, id, body = {}) {
  const { db, user } = ctx;
  const { config } = await loadConfig(ctx, id);
  const from = body.from ?? config.from;
  const to = body.to ?? config.to;
  const overrides = body.overrides ?? config.overrides ?? {};
  const strategicStorageMinPct = body.strategicStorageMinPct ?? config.strategicStorageMinPct ?? 70;

  // A preview may trial an unsaved network pick; a real run always uses the
  // stored one, so a draft plan never disagrees with its configuration.
  const networkId = body.preview === true && body.networkId ? String(body.networkId) : config.networkId;
  if (!networkId) throw badRequest("Select a saved network to dispatch over");
  if (from && to && from > to) throw badRequest("The from date must not be after the to date");
  await assertNetworkUsable(ctx, networkId);

  const result = await runDispatch(db, { networkId, from, to, overrides, strategicStorageMinPct });

  // A preview fills the config tables while the operator picks a network and
  // dates; it is not a run, so nothing is stored and the config's status and
  // latest plan are left alone.
  if (body.preview === true) return { ...result, preview: true, configId: config.id };

  const now = new Date().toISOString();
  const plan = {
    id: rid("plan"),
    configId: config.id,
    configName: config.name,
    networkId,
    status: "draft",
    runAt: now,
    updatedAt: now,
    submitted_by: user.id,
    submitted_by_role: user.role,
    submitted_at: now,
    ...result,
  };

  await db.collection(PLANS).insertOne(plan);
  await db
    .collection(CONFIGS)
    .updateOne({ id: config.id }, { $set: { latestPlanId: plan.id, latestRunAt: now, updatedAt: now } });

  const { _id, ...clean } = plan;
  return withPermissions(ctx, clean, analyzeNetwork(await db.collection("networks").findOne({ id: networkId })));
}

// A plan's network: stored by newer runs, carried in `network` by older ones,
// and otherwise only reachable through its configuration.
async function resolvePlanNetworkId(db, plan) {
  const direct = planNetworkId(plan);
  if (direct || !plan.configId) return direct;
  const config = await db.collection(CONFIGS).findOne({ id: plan.configId }, { projection: { _id: 0, networkId: 1 } });
  return config?.networkId ?? null;
}

async function loadPlan(ctx, id) {
  const plan = await ctx.db.collection(PLANS).findOne({ id }, { projection: { _id: 0 } });
  if (!plan) throw notFound("Dispatch plan not found");
  const networkId = await resolvePlanNetworkId(ctx.db, plan);
  const facts = networkId ? (await networkFactsById(ctx.db)).get(networkId) : undefined;
  if (!canUseWholeNetwork(ctx.user, facts)) throw forbidden("You do not have access to this plan");
  return { plan, facts };
}

// Publishing writes by asset, and the network may have changed since the run.
function planAssetsInScope(ctx, plan) {
  const rows = [...(plan.plantAllocations || []), ...(plan.demandVerdicts || []), ...(plan.maintenanceVerdicts || [])];
  const inScope = assetInScope(ctx);
  return rows.every((row) => inScope(row.assetId));
}

// The client can't compute this: it never sees a partial network's other systems.
const withPermissions = (ctx, plan, facts) => ({
  ...plan,
  permissions: { canPublish: canPublishPlan(ctx.user, plan, facts) && planAssetsInScope(ctx, plan) },
});

export async function getDispatchPlan(ctx, id) {
  const { plan, facts } = await loadPlan(ctx, id);
  return withPermissions(ctx, plan, facts);
}

export async function updateDispatchPlanDecisions(ctx, id, body = {}) {
  const { db } = ctx;
  const { plan, facts } = await loadPlan(ctx, id);
  if (plan.status !== "draft") throw badRequest("Published plans cannot be edited");

  const { maintenanceVerdicts, demandVerdicts } = applyDecisionPatches(plan, body);
  const updated = { ...plan, maintenanceVerdicts, demandVerdicts };
  const updatedAt = new Date().toISOString();
  const result = await db.collection(PLANS).updateOne({ id, status: "draft" }, {
    $set: { maintenanceVerdicts, demandVerdicts, updatedAt },
  });
  if (!result.modifiedCount) throw badRequest("This draft changed while decisions were being saved; reload it and try again");
  return withPermissions(ctx, { ...updated, updatedAt }, facts);
}

const PUBLISH_CLAIM_MS = 10 * 60 * 1000;

/**
 * Takes the plan out of draft atomically, so simultaneous publishes can't both
 * write and a late decision edit can't change what's published. A claim left by
 * a crashed process expires; re-running it is safe because the writes are upserts.
 */
async function claimPlanForPublish(db, id) {
  const now = new Date();
  const expired = new Date(now.getTime() - PUBLISH_CLAIM_MS).toISOString();
  const claim = await db.collection(PLANS).updateOne(
    { id, $or: [{ status: "draft" }, { status: "publishing", publishing_started_at: { $lt: expired } }] },
    { $set: { status: "publishing", publishing_started_at: now.toISOString() } },
  );
  if (!claim.modifiedCount) throw badRequest("This plan is already being published");
  return db.collection(PLANS).findOne({ id }, { projection: { _id: 0 } });
}

export async function publishDispatchPlan(ctx, id) {
  const { plan, facts } = await loadPlan(ctx, id);
  if (!canPublishPlan(ctx.user, plan, facts)) throw forbidden("You cannot publish this plan");
  if (!planAssetsInScope(ctx, plan)) throw forbidden("This plan touches assets outside your scope");
  if (plan.status === "published") throw badRequest("This plan has already been published");
  const claimed = await claimPlanForPublish(ctx.db, id);
  let result;
  try {
    validatePlanDecisions(claimed);
    result = await publishPlan(ctx, claimed);
  } catch (err) {
    await ctx.db.collection(PLANS).updateOne(
      { id, status: "publishing" },
      { $set: { status: "draft" }, $unset: { publishing_started_at: "" } },
    );
    throw err;
  }
  await writeAudit(ctx, {
    action: "plan_published",
    targetType: "dispatch_plan",
    targetId: plan.id,
    targetName: plan.configName,
    systemIds: facts?.systemIds ?? [],
    details: result.counts,
  });
  return result;
}
