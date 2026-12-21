// Start a company over on the Asset Registry's assets: pull them, remove the
// test assets and everything built on them, and generate fresh test inputs for
// the real assets (testData.js). For a company whose data is test data only.
//
// Without `apply` nothing changes: the registry is read, not pulled, and the
// report says what would be removed and generated. With `apply`:
//   1. pull from the registry (assetRegistrySync.js); stop if that fails,
//      so nothing is removed before the real assets are in;
//   2. remove every asset the registry didn't supply (source ≠ "registry"),
//      including any made in the Network Builder;
//   3. empty the test-input collections (INPUT_COLLECTIONS) and the networks,
//      simulation configs and dispatch plans, which name the old assets;
//   4. insert the generated inputs.
// Audit and activity logs, transmission systems and lines, users, pipelines
// and valves are left as they are.
import { ASSET_CATEGORIES } from "./assetRegistry.js";
import { fetchRegistryAssets, registryConfig, registryDocToRow, syncAssets, syncsCompany } from "./assetRegistrySync.js";
import { INPUT_COLLECTIONS, buildTestInputs, countInputs } from "./testData.js";
import { writeAudit } from "./auditLog.js";

export const PLAN_COLLECTIONS = ["networks", "simulationConfigs", "dispatchPlans"];
const INSERT_BATCH = 5000;

// Who "submitted" the generated inputs: the company's first active user with
// the most senior role found, per portal.
const SUBMITTER_ROLES = {
  production: ["production_gm", "plant_manager", "plant_operator", "bundle_manager"],
  demand: ["distribution_gm", "city_gate_manager", "city_gate_operator", "regional_manager", "cluster_manager"],
  transmission: ["transmission_gm", "transmission_system_manager", "transmission_system_operator"],
  economic: ["commercial_gm", "wpa_manager", "tsa_manager", "osa_manager"],
};

export async function findSubmitters(usersDb, company) {
  const users = await usersDb.collection("users")
    .find({ company, status: "active" }, { projection: { _id: 1, portal: 1, role: 1 } }).toArray();
  const out = {};
  for (const [portal, roles] of Object.entries(SUBMITTER_ROLES)) {
    for (const role of roles) {
      const u = users.find((x) => x.portal === portal && x.role === role);
      if (u) { out[portal] = { id: String(u._id), role }; break; }
    }
  }
  return out;
}

/** The registry's assets as they would be stored, by category (for a dry run: nothing is written). */
async function registryAssetsPreview(config, fetchImpl) {
  const byCat = { plants: [], pumps: [], cityGates: [], tanks: [] };
  for (const doc of await fetchRegistryAssets(config, { fetchImpl })) {
    const { category, fields } = registryDocToRow(doc);
    if (fields) byCat[ASSET_CATEGORIES[category]].push({ ...fields, source: "registry" });
  }
  return byCat;
}

async function storedRegistryAssets(db) {
  const byCat = {};
  for (const name of Object.values(ASSET_CATEGORIES)) {
    byCat[name] = await db.collection(name).find({ source: "registry" }, { projection: { _id: 0 } }).toArray();
  }
  return byCat;
}

/**
 * @returns {{ applied, pull, registryAssets, remove: Record<string, number>, generate: Record<string, number> }}
 */
export async function resetTestData({
  db, usersDb, company, apply = false, config = registryConfig(), fetchImpl = fetch, today = new Date(), seed,
}) {
  if (!config) throw new Error("Set ASSET_REGISTRY_API_URL, ASSET_REGISTRY_API_KEY and ASSET_REGISTRY_COMPANY first");
  if (!syncsCompany(company, config)) {
    throw new Error(`ASSET_REGISTRY_COMPANY is "${config.company}", not "${company}": the registry's assets go to that company only`);
  }

  let pull = null;
  let assets;
  if (apply) {
    pull = await syncAssets({ db, config, fetchImpl });
    if (pull.skipped) throw new Error(`The registry pull was skipped (${pull.skipped}); try again in a moment`);
    assets = await storedRegistryAssets(db);
  } else {
    assets = await registryAssetsPreview(config, fetchImpl);
  }
  const registryAssets = Object.fromEntries(Object.entries(assets).map(([c, list]) => [c, list.length]));
  if (!Object.values(registryAssets).some(Boolean)) {
    throw new Error("The Asset Registry has no assets WIDispatch can store; nothing was changed");
  }

  const remove = {};
  for (const name of Object.values(ASSET_CATEGORIES)) {
    remove[name] = await db.collection(name).countDocuments({ source: { $ne: "registry" } });
  }
  for (const name of [...INPUT_COLLECTIONS, ...PLAN_COLLECTIONS]) remove[name] = await db.collection(name).countDocuments({});

  const inputs = buildTestInputs({
    assets: { plants: assets.plants, pumps: assets.pumps, cityGates: assets.cityGates },
    users: await findSubmitters(usersDb, company), today, ...(seed ? { seed } : {}),
  });
  const generate = countInputs(inputs);

  if (apply) {
    for (const name of Object.values(ASSET_CATEGORIES)) await db.collection(name).deleteMany({ source: { $ne: "registry" } });
    for (const name of [...INPUT_COLLECTIONS, ...PLAN_COLLECTIONS]) await db.collection(name).deleteMany({});
    for (const [name, docs] of Object.entries(inputs)) {
      for (let i = 0; i < docs.length; i += INSERT_BATCH) {
        await db.collection(name).insertMany(docs.slice(i, i + INSERT_BATCH), { ordered: false });
      }
    }
    await writeAudit({ db, user: { id: null, name: "Test data reset", role: "system" } }, {
      action: "test_data_reset", targetType: "company", targetName: company, details: { registryAssets, remove, generate },
    });
  }
  return { applied: apply, pull, registryAssets, remove, generate };
}
