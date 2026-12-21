import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startHarness } from "./testing/authHelper.js";

// The Asset Registry pull against a real (throwaway) MongoDB and the real API:
// what it writes into the company's asset collections, what it leaves alone, and
// that registry assets are read-only through the API.

let h;
// Imported only after the harness has pointed MONGODB_URI at its throwaway mongod:
// a static import would load db.js first, with the URI from .env.local.
let syncAssets;
let registry; // a fake Asset Registry: GET /api/v1/assets serves `registryAssets`
let registryAssets = [];
let registryDelayMs = 0;

const ENV = { ASSET_REGISTRY_API_KEY: "swr_test", ASSET_REGISTRY_COMPANY: "acme" };

before(async () => {
  h = await startHarness();
  ({ syncAssets } = await import("./assetRegistrySync.js"));
  registry = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${ENV.ASSET_REGISTRY_API_KEY}`) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Unknown or revoked API key" } }));
    }
    if (registryDelayMs) await new Promise((r) => setTimeout(r, registryDelayMs));
    const offset = Number(new URL(req.url, "http://x").searchParams.get("offset") || 0);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ assets: registryAssets.slice(offset), total: registryAssets.length }));
  });
  await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, ENV, { ASSET_REGISTRY_API_URL: `http://127.0.0.1:${registry.address().port}` });
});
beforeEach(async () => {
  await h.reseed();
  registryDelayMs = 0;
  registryAssets = [
    { id: "r-plant", category: "plant", name: "Registry plant", asset_type: "Seawater desalination", status: "operational", taxonomy_node_id: "plant.swd", version: 3, note: "first" },
    { id: "r-gate", category: "handover_point", name: "Registry gate", asset_type: "Handover point/city gate", status: "operational" },
    // The harness's CSV-era tank (StorageID only): the registry takes it over.
    { id: "t-a", category: "tank", name: "Tank A (registry)", asset_type: "Storage tank", status: "operational", specifications: { total_capacity_m3: 5000 } },
    { id: "r-valve", category: "valve", name: "Not a WIDispatch category" },
  ];
});
after(async () => {
  await new Promise((resolve) => registry.close(resolve));
  await h.stop();
});

const pull = () => syncAssets({ db: h.companyDb });
const plants = () => h.companyDb.collection("plants");

test("the first pull adds registry assets, takes over a matching tank and keeps WIDispatch's own", async () => {
  const r = await pull();
  assert.equal(r.firstPull, true);
  assert.deepEqual(
    { fetched: r.fetched, inserted: r.inserted, claimed: r.claimed, updated: r.updated, retired: r.retired, notStored: r.notStored },
    { fetched: 4, inserted: 2, claimed: 1, updated: 0, retired: 0, notStored: 1 }
  );
  assert.equal(r.skippedAssets[0].id, "r-valve");

  const plant = await plants().findOne({ id: "r-plant" });
  assert.equal(plant.source, "registry");
  assert.equal(plant.name, "Registry plant");
  assert.equal(plant.category, undefined, "the collection says the category");
  assert.equal(plant.taxonomy_node_id, undefined, "registry bookkeeping is not stored");
  assert.equal(plant.version, undefined);

  const tank = await h.companyDb.collection("tanks").findOne({ StorageID: "t-a" });
  assert.equal(tank.source, "registry");
  assert.equal(tank.id, "t-a");
  assert.equal(tank.name, "Tank A (registry)");
  assert.equal(await h.companyDb.collection("tanks").countDocuments({ $or: [{ id: "t-a" }, { StorageID: "t-a" }] }), 1, "no second copy");

  const own = await plants().findOne({ id: "p-a" });
  assert.equal(own.source, undefined, "WIDispatch's plant is untouched");
  assert.equal(r.local, await h.companyDb.collection("plants").countDocuments({ source: { $ne: "registry" } })
    + await h.companyDb.collection("pumps").countDocuments({})
    + await h.companyDb.collection("cityGates").countDocuments({ source: { $ne: "registry" } })
    + await h.companyDb.collection("tanks").countDocuments({ source: { $ne: "registry" } }));

  const audit = await h.companyDb.collection("auditLogs").findOne({ action: "asset_registry_sync" });
  assert.equal(audit.user_name, "Asset Registry sync");
  assert.equal(audit.metadata.details.inserted, 2);
});

test("a later pull writes only what changed, drops removed fields, and retires what the registry dropped", async () => {
  await pull();
  registryAssets[0] = { ...registryAssets[0], name: "Renamed plant" };
  delete registryAssets[0].note;
  registryAssets.splice(1, 1); // r-gate leaves the registry
  const r = await pull();
  assert.equal(r.firstPull, false);
  assert.deepEqual({ inserted: r.inserted, updated: r.updated, unchanged: r.unchanged, retired: r.retired }, { inserted: 0, updated: 1, unchanged: 1, retired: 1 });

  const plant = await plants().findOne({ id: "r-plant" });
  assert.equal(plant.name, "Renamed plant");
  assert.equal("note" in plant, false, "a field the registry dropped goes");

  const gate = await h.companyDb.collection("cityGates").findOne({ id: "r-gate" });
  assert.equal(gate.active, false);
  assert.equal(gate.status, "decommissioned");
  assert.ok(await h.companyDb.collection("cityGates").findOne({ id: "g-a", source: { $exists: false } }), "WIDispatch's gate is not retired");

  const again = await pull();
  assert.deepEqual({ updated: again.updated, retired: again.retired, unchanged: again.unchanged }, { updated: 0, retired: 0, unchanged: 2 });
});

test("an asset that comes back gets the registry's status again", async () => {
  await pull();
  const gate = registryAssets.splice(1, 1)[0];
  await pull();
  registryAssets.push(gate);
  const r = await pull();
  assert.equal(r.updated, 1);
  const stored = await h.companyDb.collection("cityGates").findOne({ id: "r-gate" });
  assert.equal(stored.status, "operational");
  assert.notEqual(stored.active, false);
});

test("an asset whose category changed moves collection", async () => {
  await pull();
  registryAssets[0] = { ...registryAssets[0], category: "pump", asset_type: "Pumping station" };
  const r = await pull();
  assert.equal(r.moved, 1);
  assert.equal(await plants().findOne({ id: "r-plant" }), null);
  assert.equal((await h.companyDb.collection("pumps").findOne({ id: "r-plant" })).source, "registry");
});

test("nothing changes when the registry fails or returns no assets", async () => {
  await pull();
  const before = await plants().find({}, { projection: { _id: 0 } }).toArray();
  registryAssets = [];
  await assert.rejects(pull(), /returned no assets/);
  process.env.ASSET_REGISTRY_API_KEY = "wrong";
  try {
    await assert.rejects(syncAssets({ db: h.companyDb }), /answered 401/);
  } finally {
    process.env.ASSET_REGISTRY_API_KEY = ENV.ASSET_REGISTRY_API_KEY;
  }
  assert.deepEqual(await plants().find({}, { projection: { _id: 0 } }).toArray(), before);
  const gm = await h.signIn("gm");
  const status = (await gm.get("/api/assets/registry-sync")).json;
  assert.equal(status.lastStatus, "error");
  assert.match(status.lastError, /401/);
  // Below manager, only that it failed: the error can name hosts and the registry's messages.
  const operator = await h.signIn("operatorA");
  const theirs = (await operator.get("/api/assets/registry-sync")).json;
  assert.equal(theirs.lastStatus, "error");
  assert.doesNotMatch(theirs.lastError, /401|127\.0\.0\.1/);
});

test("only managers see which assets couldn't be stored", async () => {
  await pull();
  const gm = await h.signIn("gm");
  assert.equal((await gm.get("/api/assets/registry-sync")).json.lastCounts.skippedAssets[0].id, "r-valve");
  const operator = await h.signIn("operatorA");
  const counts = (await operator.get("/api/assets/registry-sync")).json.lastCounts;
  assert.equal(counts.notStored, 1);
  assert.equal(counts.skippedAssets, undefined);
});

test("two pulls at once: one runs, the other is skipped", async () => {
  registryDelayMs = 200;
  const results = await Promise.all([pull(), pull()]);
  assert.deepEqual(results.filter((r) => r.skipped).map((r) => r.skipped), ["already running"]);
  // The lease is released: the next pull runs.
  registryDelayMs = 0;
  assert.equal((await pull()).skipped, undefined);
});

test("registry assets are read-only through the API; WIDispatch's own are not", async () => {
  await pull();
  const gm = await h.signIn("gm");
  const put = await gm.put("/api/assets/r-plant", { name: "Edited" });
  assert.equal(put.status, 409);
  assert.match(put.json.error, /managed in the Asset Registry/);
  assert.equal((await gm.put("/api/assets/t-a", { name: "Edited" })).status, 409, "a taken-over tank too");
  assert.equal((await gm.delete("/api/assets/r-plant")).status, 409);
  assert.equal((await plants().findOne({ id: "r-plant" })).name, "Registry plant");
  assert.equal((await gm.put("/api/assets/p-a", { name: "Edited" })).status, 200);
  assert.equal((await gm.post("/api/assets", { category: "plant", id: "r-plant", name: "Dup", asset_type: "Seawater desalination" })).status, 409);
});

test("the asset list and detail say who owns each asset, without the sync's bookkeeping", async () => {
  await pull();
  const gm = await h.signIn("gm");
  const { assets } = (await gm.get("/api/assets?limit=5000")).json;
  const byId = Object.fromEntries(assets.map((a) => [a.id, a]));
  assert.equal(byId["r-plant"].source, "registry");
  assert.equal(byId["p-a"].source, "widispatch");
  const detail = (await gm.get("/api/assets/r-plant")).json;
  assert.equal(detail.source, "registry");
  assert.equal(detail.registry_hash, undefined);
  assert.equal(detail.registry_keys, undefined);
});

test("status and Pull now are for the configured company only", async () => {
  const gm = await h.signIn("gm");
  assert.deepEqual((await gm.get("/api/assets/registry-sync")).json.enabled, true);
  const pulled = await gm.post("/api/assets/registry-sync", {});
  assert.equal(pulled.status, 200);
  assert.equal(pulled.json.inserted, 2);
  assert.ok(pulled.json.status.lastChangedAt);

  const other = await h.signIn("otherCompanyGm");
  assert.deepEqual((await other.get("/api/assets/registry-sync")).json, { enabled: false });
  assert.equal((await other.post("/api/assets/registry-sync", {})).status, 409);

  const operator = await h.signIn("operatorA");
  assert.equal((await operator.post("/api/assets/registry-sync", {})).status, 403);
});

test("Pull now reports the registry being unreachable as 502", async () => {
  const gm = await h.signIn("gm");
  const url = process.env.ASSET_REGISTRY_API_URL;
  process.env.ASSET_REGISTRY_API_URL = "http://127.0.0.1:1";
  try {
    const res = await gm.post("/api/assets/registry-sync", {});
    assert.equal(res.status, 502);
    assert.match(res.json.error, /Could not reach the Asset Registry/);
  } finally {
    process.env.ASSET_REGISTRY_API_URL = url;
  }
});

test("an asset a company index refuses is reported as not stored, and the rest are still written", async () => {
  // The indexes a real company database has: the admin portal's unique `id`, and
  // wd_wtco's unique cityGates.external_id (not sparse: one gate without it at most).
  const gates = h.companyDb.collection("cityGates");
  await gates.updateOne({ id: "g-a" }, { $set: { external_id: "CG-A" } });
  await gates.updateOne({ id: "g-b" }, { $set: { external_id: "CG-B" } });
  for (const name of ["plants", "pumps", "cityGates"]) await h.companyDb.collection(name).createIndex({ id: 1 }, { unique: true });
  await gates.createIndex({ external_id: 1 }, { unique: true });

  registryAssets.push(
    { id: "r-gate-2", category: "handover_point", name: "Second gate without an external id", status: "operational" },
    { id: "r-gate-3", category: "handover_point", name: "Same external id as g-a", external_id: "CG-A", status: "operational" },
    { id: "r-plant-2", category: "plant", name: "After the refused gates", asset_type: "Water purification" },
  );
  const r = await pull();
  assert.equal(r.inserted, 3, "r-plant, r-plant-2 and r-gate (the tank is taken over)");
  const refused = Object.fromEntries(r.skippedAssets.map((s) => [s.id, s.reason]));
  assert.match(refused["r-gate-2"], /cityGates already has .*external_id: null/);
  assert.match(refused["r-gate-3"], /cityGates already has .*external_id: "CG-A"/);
  assert.equal(r.notStored, 3, "the valve and the two refused gates");
  assert.ok(await plants().findOne({ id: "r-plant-2" }), "written despite the refused gates");
  assert.equal((await gates.findOne({ id: "g-a" })).source, undefined, "WIDispatch's gate untouched");

  const status = (await (await h.signIn("gm")).get("/api/assets/registry-sync")).json;
  assert.equal(status.lastStatus, "ok");

  // Next run: tried again, refused again, never retired (the registry still has them).
  const again = await pull();
  assert.equal(again.notStored, 3);
  assert.equal(again.retired, 0);
});

test("an asset made in WIDispatch is stored with source \"widispatch\", whatever the request says", async () => {
  await pull();
  const gm = await h.signIn("gm");
  const made = await gm.post("/api/assets", { category: "plant", id: "nb-plant", name: "From the Network Builder", asset_type: "Seawater desalination", source: "registry" });
  assert.equal(made.status, 201);
  const stored = await plants().findOne({ id: "nb-plant" });
  assert.equal(stored.source, "widispatch");
  assert.equal((await gm.get("/api/assets/nb-plant")).json.source, "widispatch");
  // Still WIDispatch's: editable, and the next pull leaves it alone.
  assert.equal((await gm.put("/api/assets/nb-plant", { name: "Renamed" })).status, 200);
  await pull();
  assert.equal((await plants().findOne({ id: "nb-plant" })).name, "Renamed");
});
