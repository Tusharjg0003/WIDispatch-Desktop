import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { pipe, startHarness } from "./testing/authHelper.js";

// The test-data reset against a real (throwaway) MongoDB and a fake Asset Registry:
// what it removes, what it generates, and that a network built on the registry's
// assets dispatches on the generated inputs.

let h;
let resetTestData; // imported after the harness points MONGODB_URI at its mongod
let registry;
let registryAssets = [];
const ENV = { ASSET_REGISTRY_API_KEY: "swr_test", ASSET_REGISTRY_COMPANY: "acme" };
const today = () => new Date();
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

before(async () => {
  h = await startHarness();
  ({ resetTestData } = await import("./resetTestData.js"));
  registry = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ assets: registryAssets, total: registryAssets.length }));
  });
  await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, ENV, { ASSET_REGISTRY_API_URL: `http://127.0.0.1:${registry.address().port}` });
});
beforeEach(async () => {
  await h.reseed();
  registryAssets = [
    { id: "plant-x1", category: "plant", name: "Registry desal", asset_type: "Seawater desalination", status: "operational", region: "Makkah", latitude: 21.5, longitude: 39.2, specifications: { design_capacity: 100000 } },
    { id: "swa-gate-001", category: "handover_point", name: "Registry gate", asset_type: "Handover point/city gate", status: "operational", region: "Makkah", latitude: 21.6, longitude: 39.3, external_id: "GATE_001" },
    { id: "pump-x1", category: "pump", name: "Registry pump", asset_type: "Pumping station", status: "operational" },
    { id: "nwc-tank-001", category: "tank", name: "Registry tank", status: "operational", specifications: { total_capacity_m3: 5000 } },
  ];
  // The company's submitters, as the admin portal makes them.
  await h.usersDb.collection("users").insertMany([
    { email: "prod@test.local", portal: "production", role: "production_gm", company: "acme", status: "active" },
    { email: "dem@test.local", portal: "demand", role: "distribution_gm", company: "acme", status: "active" },
  ]);
});
after(async () => {
  await new Promise((resolve) => registry.close(resolve));
  await h.stop();
});

const reset = (apply) => resetTestData({ db: h.companyDb, usersDb: h.usersDb, company: "acme", apply, today: today() });
const count = (name, q = {}) => h.companyDb.collection(name).countDocuments(q);

test("without --apply it reports and changes nothing", async () => {
  const before = {};
  for (const n of ["plants", "cityGates", "demandInputs", "networks", "dispatchPlans"]) before[n] = await count(n);
  const r = await reset(false);
  assert.equal(r.applied, false);
  assert.deepEqual(r.registryAssets, { plants: 1, pumps: 1, cityGates: 1, tanks: 1 });
  assert.equal(r.remove.plants, before.plants);
  assert.equal(r.remove.networks, before.networks);
  assert.equal(r.generate.demandInputs, 121);
  for (const [n, c] of Object.entries(before)) assert.equal(await count(n), c, `${n} untouched`);
  assert.equal(await count("plants", { source: "registry" }), 0, "nothing pulled");
});

test("--apply leaves only registry assets, clears the old inputs and plans, and generates new ones", async () => {
  const r = await reset(true);
  assert.equal(r.pull.inserted, 4);
  for (const n of ["plants", "pumps", "cityGates", "tanks"]) {
    assert.equal(await count(n, { source: { $ne: "registry" } }), 0, `${n}: test assets gone`);
    assert.equal(await count(n, { source: "registry" }), 1, `${n}: the registry's`);
  }
  for (const n of ["networks", "simulationConfigs", "dispatchPlans"]) assert.equal(await count(n), 0, `${n} cleared`);
  assert.equal(await count("demandInputs", { plant_id: "g-a" }), 0, "old inputs gone");
  assert.equal(await count("demandInputs"), 121);
  assert.equal(await count("demandInputs", { plant_id: "swa-gate-001", data_source: "synthetic-test" }), 121);
  assert.equal(await count("productionInputs", { plant_id: "plant-x1", handover_point_id: "swa-gate-001" }), 121);
  const sample = await h.companyDb.collection("demandInputs").findOne({ submission_status: "approved" });
  assert.equal(sample.submitted_by, (await h.usersDb.collection("users").findOne({ email: "dem@test.local" }))._id.toString());
  assert.ok(await h.companyDb.collection("auditLogs").findOne({ action: "test_data_reset" }));
  // Logs and transmission systems are kept.
  assert.ok(await count("transmissionSystems") > 0);
  assert.ok(await h.companyDb.collection("auditLogs").findOne({ id: "foreign-log" }));
});

test("a network built on the registry's assets dispatches on the generated inputs", async () => {
  await reset(true);
  const gm = await h.signIn("gm");
  const node = (assetId, category) => ({ data: { id: `n-${assetId}`, assetId, category, label: assetId }, position: { x: 0, y: 0 } });
  const net = await gm.post("/api/networks", {
    name: "Registry network",
    nodes: [node("plant-x1", "plant"), node("swa-gate-001", "handover_point")],
    edges: [pipe("e1", "plant-x1", "swa-gate-001", "sysA")],
  });
  assert.equal(net.status, 201, JSON.stringify(net.json));
  const cfg = await gm.post("/api/simulation-configs", { name: "Next week", networkId: net.json.id, from: day(1), to: day(7), overrides: {} });
  assert.ok(cfg.status < 300, JSON.stringify(cfg.json));
  const run = await gm.post(`/api/simulation-configs/${cfg.json.id}/run`, {});
  assert.ok(run.status < 300, JSON.stringify(run.json));
  const allocated = (run.json.plantAllocations ?? run.json.plan?.plantAllocations ?? []).reduce((s, a) => s + (a.allocatedM3 ?? 0), 0);
  assert.ok(allocated > 0, `the plant supplies the gate's demand (${JSON.stringify(run.json).slice(0, 400)})`);
});

test("it refuses a company the registry doesn't feed, and a failed pull removes nothing", async () => {
  await assert.rejects(resetTestData({ db: h.companyDb, usersDb: h.usersDb, company: "other", apply: true }), /ASSET_REGISTRY_COMPANY is "acme"/);
  const url = process.env.ASSET_REGISTRY_API_URL;
  process.env.ASSET_REGISTRY_API_URL = "http://127.0.0.1:1";
  try {
    await assert.rejects(reset(true), /Could not reach the Asset Registry/);
  } finally {
    process.env.ASSET_REGISTRY_API_URL = url;
  }
  assert.ok(await count("plants", { id: "p-a" }), "test assets still there");
  assert.ok(await count("networks"), "networks still there");
});
