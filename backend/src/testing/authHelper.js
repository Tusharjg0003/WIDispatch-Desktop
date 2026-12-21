// Integration test harness: a throwaway mongod plus the real Express app.
//
// MONGODB_URI is pointed at the throwaway instance before the app is imported
// (dotenv never overrides a variable that's already set), so these tests can't
// touch a shared database.

import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import { MongoClient, ObjectId } from "mongodb";

const PASSWORD = "correct horse";
const HASH = bcrypt.hashSync(PASSWORD, 4);

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.on("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

async function waitForMongo(uri) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 200 });
    try {
      await client.connect();
      return client;
    } catch {
      await client.close().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("mongod did not start");
}

// Node ids double as asset ids so fixtures read easily.
const node = (assetId, category = "plant") => ({ data: { id: `n-${assetId}`, assetId, category, label: assetId }, position: { x: 0, y: 0 } });
export const pipe = (id, from, to, systemId) => ({
  data: { id, source: `n-${from}`, target: `n-${to}`, meta: { specifications: systemId ? { transmissionSystemId: systemId } : {} } },
});
export { node };

const iso = (d) => `2026-01-0${d}`;

function companyData() {
  return {
    transmissionSystems: [{ id: "sysA", name: "A" }, { id: "sysB", name: "B" }, { id: "sysC", name: "C (no pipes)" }],
    transmissionLines: [
      { id: "lineA", name: "Line A", systemId: "sysA" },
      { id: "lineB", name: "Line B", transmissionSystemId: "sysB" },
      { id: "lineNone", name: "Line without system" },
    ],
    plants: ["p-a", "p-b", "p-lone"].map((id) => ({ id, name: `Plant ${id}`, status: "operational", asset_type: "Seawater Desalination", specifications: { design_capacity: 1000 } })),
    pumps: [{ id: "pump-shared", name: "Shared pump", status: "operational", asset_type: "Pumping station" }],
    cityGates: ["g-a", "g-b"].map((id) => ({ id, name: `Gate ${id}`, status: "operational", asset_type: "City Gate" })),
    // Tanks in real data carry only the CSV-era id.
    tanks: [{ StorageID: "t-a", StorageDescriptionEN: "Tank A", OperationalStatus: "In Operation" }, { StorageID: "t-lone", StorageDescriptionEN: "Lone tank" }],
    networks: [
      {
        id: "netA", name: "Net A", description: "",
        nodes: [node("p-a"), node("g-a", "handover_point"), { id: "n-t-a", assetId: "t-a", category: "tank" }],
        // One bare element, the way older saves stored them.
        edges: [pipe("e1", "p-a", "g-a", "sysA"), { id: "e2", source: "n-p-a", target: "n-t-a", meta: { specifications: { transmissionSystemId: "sysA" } } }],
      },
      { id: "netB", name: "Net B", description: "", nodes: [node("p-b"), node("g-b", "handover_point")], edges: [pipe("e3", "p-b", "g-b", "sysB")] },
      {
        id: "netAB", name: "Net AB", description: "",
        nodes: [node("p-a"), node("pump-shared", "pump"), node("g-b", "handover_point")],
        edges: [pipe("e4", "p-a", "pump-shared", "sysA"), pipe("e5", "pump-shared", "g-b", "sysB")],
      },
      { id: "netLoose", name: "Unassigned pipe", description: "", nodes: [node("p-a"), node("g-a", "handover_point")], edges: [pipe("e6", "p-a", "g-a", "sysA"), pipe("e7", "g-a", "p-a", null)] },
    ],
    productionInputs: [
      { id: "pi-a", plant_id: "p-a", date: iso(1), actual_m3: 100, required_m3: 90, submission_status: "approved", approved_by: "APPROVER", approved_at: "2026-01-02" },
      { id: "pi-b", plant_id: "p-b", date: iso(1), actual_m3: 900, required_m3: 800, submission_status: "approved" },
      { id: "pi-lone", plant_id: "p-lone", date: iso(1), actual_m3: 9000, required_m3: 8000, submission_status: "approved" },
    ],
    demandInputs: [
      { id: "d-a", plant_id: "g-a", date: iso(1), required_m3: 50, submission_status: "approved", submitted_by: "SUBMITTER", submitted_by_role: "city_gate_manager" },
      { id: "d-odd", plant_id: "g-a", date: iso(2), required_m3: 5, submission_status: "approved", submitted_by_role: "constructor" },
      { id: "d-b", plant_id: "g-b", date: iso(1), required_m3: 500, submission_status: "approved" },
    ],
    maintenanceRecords: [
      { id: "m-a", plant_id: "p-a", start_datetime: `${iso(1)}T00:00:00Z`, end_datetime: `${iso(2)}T00:00:00Z`, submission_status: "approved", maintenance_type: "preventive" },
      { id: "m-b", plant_id: "p-b", start_datetime: `${iso(1)}T00:00:00Z`, end_datetime: `${iso(2)}T00:00:00Z`, submission_status: "approved", maintenance_type: "preventive" },
    ],
    qualityRecords: [
      { id: "q-a", plant_id: "p-a", sampling_datetime: `${iso(1)}T00:00:00Z`, submission_status: "approved" },
      { id: "q-b", plant_id: "p-b", sampling_datetime: `${iso(1)}T00:00:00Z`, submission_status: "approved" },
    ],
    outages: [
      { plant_id: "p-a", start_datetime: `${iso(1)}T00:00:00Z`, submission_status: "approved", actual_loss_m3: 1 },
      { plant_id: "p-b", start_datetime: `${iso(1)}T00:00:00Z`, submission_status: "approved", actual_loss_m3: 10 },
    ],
    PlantEnergyRecords: [
      { id: "en-a", plant_id: "p-a", date: iso(1), energy_kwh: 1200, submitted_by: "x" },
      { id: "en-b", plant_id: "p-b", date: iso(1), energy_kwh: 9 },
    ],
    PumpEnergyRecords: [{ id: "pen-shared", plant_id: "pump-shared", date: iso(1), energy_kwh: 3400 }],
    issues: [],
    financialEntries: [
      { id: "f-a", scope_type: "plant", scope_id: "p-a", submission_status: "approved", capex: 1, created_at: iso(1) },
      { id: "f-b", scope_type: "plant", scope_id: "p-b", submission_status: "approved", capex: 10, created_at: iso(1) },
    ],
    simulationConfigs: [
      { id: "cfgA", name: "A", networkId: "netA", from: iso(1), to: iso(1), overrides: {}, updatedAt: iso(1) },
      { id: "cfgAB", name: "AB", networkId: "netAB", from: iso(1), to: iso(1), overrides: {}, updatedAt: iso(1) },
      { id: "cfgDraft", name: "Draft", networkId: null, created_by: "SET_BY_SEED", from: iso(1), to: iso(1), overrides: {}, updatedAt: iso(1) },
    ],
    dispatchPlans: [
      // Existing plans carry only `network`, with no submitter.
      { id: "planLegacy", configId: "cfgA", configName: "A", status: "draft", network: { id: "netA", name: "Net A" }, runAt: iso(3), plantAllocations: [{ assetId: "p-a", date: iso(1), allocatedM3: 10, status: "approved" }], demandVerdicts: [], maintenanceVerdicts: [] },
      { id: "planByGm", configId: "cfgA", configName: "A", networkId: "netA", status: "draft", submitted_by_role: "dispatch_gm", runAt: iso(2), plantAllocations: [], demandVerdicts: [], maintenanceVerdicts: [] },
      { id: "planAB", configId: "cfgAB", configName: "AB", networkId: "netAB", status: "draft", runAt: iso(1), plantAllocations: [], demandVerdicts: [], maintenanceVerdicts: [] },
      { id: "planStale", configId: "cfgA", configName: "A", networkId: "netA", status: "draft", runAt: iso(1), plantAllocations: [{ assetId: "p-b", date: iso(1), allocatedM3: 10, status: "approved" }], demandVerdicts: [], maintenanceVerdicts: [] },
    ],
    auditLogs: [
      { id: "foreign-log", action: "foreign", metadata: { portal: "transmission", user_role: "transmission_gm" }, timestamp: iso(1) },
      { id: "legacy-log", action: "legacy", metadata: { user_role: "commercial_gm" }, timestamp: iso(1) },
    ],
  };
}

export const USERS = {
  gm: { role: "dispatch_gm", scope: {} },
  managerA: { role: "dispatch_manager", scope: { system_ids: ["sysA"] } },
  managerB: { role: "dispatch_manager", scope: { system_ids: ["sysB"] } },
  managerAB: { role: "dispatch_manager", scope: { system_ids: ["sysA", "sysB"] } },
  operatorA: { role: "dispatch_operator", scope: { system_ids: ["sysA"] } },
  operatorAB: { role: "dispatch_operator", scope: { system_ids: ["sysA", "sysB"] } },
  emptyScope: { role: "dispatch_manager", scope: { system_ids: [] } },
};

export async function startHarness() {
  const dbPath = await mkdtemp(path.join(os.tmpdir(), "widispatch-test-"));
  const port = await freePort();
  const mongod = spawn("mongod", ["--dbpath", dbPath, "--port", String(port), "--bind_ip", "127.0.0.1", "--quiet"], { stdio: "ignore" });
  const uri = `mongodb://127.0.0.1:${port}/unused_by_the_app`;
  process.env.MONGODB_URI = uri;
  process.env.CORS_ORIGINS = "http://allowed.test";

  const seedClient = await waitForMongo(uri);
  const { createApp } = await import("../server.js");
  const { closeDb } = await import("../db.js");
  const { app, manifest } = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const usersDb = seedClient.db("widispatch_users");
  const companyDb = seedClient.db("wd_test_acme");
  const otherDb = seedClient.db("wd_test_other");
  const ids = {};

  const addUser = async (key, fields) => {
    const _id = new ObjectId();
    ids[key] = _id.toString();
    await usersDb.collection("users").insertOne({
      _id, email: `${key.toLowerCase()}@test.local`, name: key, password_hash: HASH, company: "acme",
      portal: "dispatch", status: "active", created_at: iso(1), ...fields,
    });
  };

  async function reseed() {
    for (const db of [usersDb, companyDb, otherDb]) await db.dropDatabase();
    await usersDb.collection("companies").insertMany([
      { _id: "acme", db_name: "wd_test_acme", status: "active" },
      { _id: "other", db_name: "wd_test_other", status: "active" },
    ]);
    await usersDb.collection("users").createIndex({ email: 1, portal: 1 }, { unique: true });
    for (const [key, fields] of Object.entries(USERS)) await addUser(key, fields);
    await addUser("otherCompanyGm", { role: "dispatch_gm", scope: {}, company: "other" });
    await addUser("transmissionUser", { role: "transmission_gm", scope: {}, portal: "transmission" });
    // Same email as the GM, on another portal.
    await addUser("foreignTwin", { role: "transmission_gm", scope: {}, portal: "transmission", email: "gm@test.local", name: "Twin" });

    const data = companyData();
    data.simulationConfigs[2].created_by = ids.managerA;
    data.productionInputs[0].approved_by = ids.foreignTwin;
    data.demandInputs[0].submitted_by = ids.transmissionUser;
    for (const [name, rows] of Object.entries(data)) {
      if (rows.length) await companyDb.collection(name).insertMany(rows.map((row) => ({ ...row })));
    }
    await otherDb.collection("transmissionSystems").insertOne({ id: "sysOther", name: "Other company system" });
    await otherDb.collection("plants").insertOne({ id: "p-other", name: "Other", asset_type: "Seawater Desalination" });
  }

  const request = async (method, url, { cookie, body, headers } = {}) => {
    const res = await fetch(`${baseUrl}${url}`, {
      method,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: res.status, json, headers: res.headers };
  };

  /** A signed-in client: `as.get(url)`, `as.put(url, body)`, ... */
  async function signIn(key, password = PASSWORD) {
    const email = key.includes("@") ? key : `${key.toLowerCase()}@test.local`;
    const res = await request("POST", "/api/auth/login", { body: { email, password } });
    if (res.status !== 200) throw new Error(`login failed for ${key}: ${res.status}`);
    const cookie = res.headers.get("set-cookie").split(";")[0];
    const call = (method) => (url, body) => request(method, url, { cookie, body });
    return { cookie, user: res.json.user, get: call("GET"), post: call("POST"), put: call("PUT"), patch: call("PATCH"), delete: call("DELETE") };
  }

  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    await closeDb();
    await seedClient.close();
    mongod.kill();
    await new Promise((resolve) => mongod.once("exit", resolve));
    await rm(dbPath, { recursive: true, force: true });
  }

  return { reseed, request, signIn, stop, usersDb, companyDb, ids, manifest, app, baseUrl, password: PASSWORD };
}
