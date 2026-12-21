import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { node, pipe, startHarness } from "./testing/authHelper.js";

let h;
before(async () => { h = await startHarness(); });
beforeEach(async () => { await h.reseed(); });
after(async () => { await h.stop(); });

const ids = (rows) => rows.map((row) => row.id).sort();

// ── Authentication ───────────────────────────────────────────────────────────

test("login sets a hardened cookie and stores only the token's hash", async () => {
  const res = await h.request("POST", "/api/auth/login", { body: { email: "GM@test.local ", password: h.password } });
  assert.equal(res.status, 200);
  assert.equal(res.json.user.role, "dispatch_gm");
  assert.equal(res.json.user.password_hash, undefined);
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie, /^widispatch_dispatch_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=604800/);
  const token = cookie.split(";")[0].split("=")[1];
  const session = await h.usersDb.collection("sessions").findOne({});
  assert.equal(session._id, createHash("sha256").update(token).digest("hex"));
  assert.equal(session.portal, "dispatch");
});

test("bad credentials and non-string fields are refused alike", async () => {
  for (const body of [
    { email: "gm@test.local", password: "wrong" },
    { email: "nobody@test.local", password: h.password },
    { email: { $gt: "" }, password: h.password },
    { email: "gm@test.local", password: { $gt: "" } },
    {},
  ]) {
    const res = await h.request("POST", "/api/auth/login", { body });
    assert.equal(res.status, 401);
    assert.equal(res.json.error, "Invalid email or password");
  }
});

test("a user from another portal can't sign in here", async () => {
  const res = await h.request("POST", "/api/auth/login", { body: { email: "transmissionuser@test.local", password: h.password } });
  assert.equal(res.status, 401);
});

test("a session from another portal isn't accepted", async () => {
  const token = "a".repeat(64);
  await h.usersDb.collection("sessions").insertOne({
    _id: createHash("sha256").update(token).digest("hex"),
    user_id: h.ids.gm,
    portal: "transmission",
    created_at: new Date(),
    expires_at: new Date(Date.now() + 60_000),
  });
  const res = await h.request("GET", "/api/auth/me", { cookie: `widispatch_dispatch_session=${token}` });
  assert.equal(res.status, 401);
});

test("an expired session isn't accepted", async () => {
  const gm = await h.signIn("gm");
  await h.usersDb.collection("sessions").updateMany({}, { $set: { expires_at: new Date(Date.now() - 1000) } });
  assert.equal((await gm.get("/api/auth/me")).status, 401);
});

test("logout ends the session", async () => {
  const gm = await h.signIn("gm");
  assert.equal((await gm.post("/api/auth/logout")).status, 204);
  assert.equal((await gm.get("/api/auth/me")).status, 401);
});

test("a disabled user or company loses access on the next request", async () => {
  const manager = await h.signIn("managerA");
  await h.usersDb.collection("users").updateOne({ _id: new ObjectId(h.ids.managerA) }, { $set: { status: "disabled" } });
  assert.equal((await manager.get("/api/assets")).status, 401);

  const gm = await h.signIn("gm");
  await h.usersDb.collection("companies").updateOne({ _id: "acme" }, { $set: { status: "disabled" } });
  assert.equal((await gm.get("/api/assets")).status, 401);
});

test("role and scope changes apply on the next request", async () => {
  const manager = await h.signIn("managerA");
  assert.equal((await manager.get("/api/transmission-systems/sysB/network")).status, 403);
  await h.usersDb.collection("users").updateOne({ _id: new ObjectId(h.ids.managerA) }, { $set: { scope: { system_ids: ["sysB"] } } });
  assert.equal((await manager.get("/api/transmission-systems/sysB/network")).status, 200);
});

test("the company can't be set from the request", async () => {
  const other = await h.signIn("otherCompanyGm");
  const attempts = [
    "/api/transmission-systems?company=acme",
    "/api/transmission-systems?db=wd_test_acme",
  ];
  for (const url of attempts) {
    const res = await other.get(url);
    assert.deepEqual(res.json.systems.map((s) => s.id), ["sysOther"]);
  }
  const body = await h.request("GET", "/api/transmission-systems", { cookie: other.cookie, headers: { "x-company": "acme" } });
  assert.deepEqual(body.json.systems.map((s) => s.id), ["sysOther"]);
  assert.equal((await other.get("/api/networks/netA")).status, 404);
});

test("CORS allows only listed origins, with credentials", async () => {
  const allowed = await h.request("GET", "/api/health", { headers: { origin: "http://allowed.test" } });
  assert.equal(allowed.headers.get("access-control-allow-origin"), "http://allowed.test");
  assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
  const denied = await h.request("GET", "/api/health", { headers: { origin: "http://evil.test" } });
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
});

// ── Scope ────────────────────────────────────────────────────────────────────

test("each role sees only the correct systems, and an empty scope sees nothing", async () => {
  const seen = async (key) => ((await (await h.signIn(key)).get("/api/transmission-systems")).json.systems).map((s) => s.id).sort();
  assert.deepEqual(await seen("gm"), ["sysA", "sysB", "sysC"]);
  assert.deepEqual(await seen("managerA"), ["sysA"]);
  assert.deepEqual(await seen("operatorA"), ["sysA"]);
  assert.deepEqual(await seen("emptyScope"), []);

  const empty = await h.signIn("emptyScope");
  assert.equal((await empty.get("/api/assets")).json.total, 0);
  assert.equal((await empty.get("/api/networks")).json.total, 0);
  assert.deepEqual((await empty.get("/api/production/plants")).json, []);
  assert.equal((await empty.get("/api/production/summary")).json.kpis.totalM3, 0);
});

test("a shared asset is reachable through either system; unconnected assets are GM-only", async () => {
  const a = await h.signIn("managerA");
  const b = await h.signIn("managerB");
  const gm = await h.signIn("gm");
  assert.equal((await a.get("/api/assets/pump-shared")).status, 200);
  assert.equal((await b.get("/api/assets/pump-shared")).status, 200);
  assert.deepEqual((await a.get("/api/assets/pump-shared")).json.systemIds, ["sysA"]);
  assert.equal((await a.get("/api/assets/p-lone")).status, 403);
  assert.equal((await gm.get("/api/assets/p-lone")).status, 200);
});

test("every asset category is scoped, including tanks", async () => {
  const a = await h.signIn("managerA");
  assert.deepEqual(ids((await a.get("/api/assets")).json.assets), ["g-a", "p-a", "pump-shared", "t-a"]);
  assert.equal((await a.get("/api/assets/t-a")).status, 200);
  assert.equal((await a.get("/api/assets/t-lone")).status, 403);
  const gm = await h.signIn("gm");
  assert.equal((await gm.get("/api/assets")).json.total, 8);
});

test("registry KPIs count only in-scope assets", async () => {
  const { kpis } = (await (await h.signIn("managerA")).get("/api/assets")).json;
  assert.equal(kpis.total, 4);
  assert.equal(kpis.byCategory.plant, 1);
});

test("out-of-scope ids are 403 and unknown ids are 404", async () => {
  const a = await h.signIn("managerA");
  for (const url of [
    "/api/assets/p-b", "/api/production/plant/p-b/bundle", "/api/demand/city-gate/g-b/bundle",
    "/api/economics/plant/p-b/bundle", "/api/transmission-systems/sysB/network", "/api/networks/netB",
    "/api/production/summary?plant=p-b", "/api/production/records?plant=p-b", "/api/demand/summary?plant=g-b",
    "/api/quality?plant=p-b", "/api/transmission/summary?plant=p-b", "/api/economics?plant=p-b",
  ]) assert.equal((await a.get(url)).status, 403, url);
  for (const url of [
    "/api/assets/nope", "/api/production/plant/nope/bundle", "/api/demand/city-gate/nope/bundle",
    "/api/transmission/pump-station/nope/bundle", "/api/transmission-systems/nope/network", "/api/networks/nope",
    "/api/production/summary?plant=nope", "/api/simulation-configs/nope", "/api/dispatch-plans/nope",
  ]) assert.equal((await a.get(url)).status, 404, url);
});

test("the GM gets 404 for a plant filter that doesn't exist", async () => {
  assert.equal((await (await h.signIn("gm")).get("/api/production/summary?plant=nope")).status, 404);
});

// ── Scoped aggregates ────────────────────────────────────────────────────────

test("KPI totals exclude out-of-scope records", async () => {
  const a = await h.signIn("managerA");
  const gm = await h.signIn("gm");

  const prodA = (await a.get("/api/production/summary")).json;
  assert.equal(prodA.kpis.totalM3, 100);
  assert.equal(prodA.kpis.plantsReporting, 1);
  assert.equal(prodA.kpis.plantsOperationalTotal, 1);
  assert.deepEqual(prodA.byPlant.map((p) => p.plantId), ["p-a"]);
  assert.equal((await gm.get("/api/production/summary")).json.kpis.totalM3, 10000);

  assert.equal((await a.get("/api/demand/summary")).json.kpis.totalM3, 55);
  assert.deepEqual((await a.get("/api/production/records")).json.map((p) => p.plantId), ["p-a"]);

  const tx = (await a.get("/api/transmission/summary")).json;
  assert.equal(tx.kpis.requiredProductionM3, 90);
  assert.equal(tx.kpis.outageLossM3, 1);
  assert.equal(tx.kpis.assetsTotal, 2);
  assert.deepEqual(tx.maintenance.map((m) => m.id), ["m-a"]);

  assert.deepEqual((await a.get("/api/quality")).json.map((q) => q.id), ["q-a"]);

  const econ = (await a.get("/api/economics")).json;
  assert.equal(econ.kpis.totalCapex, 1);
  assert.deepEqual(econ.plants.map((p) => p.id), ["p-a"]);
});

test("the operations overview is built from scoped data", async () => {
  const a = await h.signIn("managerA");
  const overview = (await a.get("/api/operations/overview")).json;
  assert.equal(overview.supply.actualM3, 100);
  assert.equal(overview.pending.maintenance, 1);
  assert.equal(overview.pending.demand, 2);
  assert.ok(overview.recentRuns.every((run) => run.id !== "planAB"));
  assert.equal(overview.pending.draftPlans, 3);

  const b = await h.signIn("managerB");
  const overviewB = (await b.get("/api/operations/overview")).json;
  assert.equal(overviewB.recentRuns.length, 0);
  assert.equal(overviewB.pending.draftPlans, 0);
});

test("recent outages are scoped", async () => {
  const rows = (await (await h.signIn("managerA")).get("/api/production/outages/recent")).json;
  assert.deepEqual(rows.map((r) => r.plantId), ["p-a"]);
});

test("search excludes out-of-scope records", async () => {
  const a = await h.signIn("managerA");
  const results = (await a.get("/api/search?q=&limit=50")).json.results;
  const of = (type) => results.filter((r) => r.type === type).map((r) => r.id).sort();
  assert.deepEqual(of("asset"), ["g-a", "p-a", "pump-shared", "t-a"]);
  assert.deepEqual(of("network"), ["netA", "netAB", "netLoose"]);
  assert.deepEqual(of("simulation"), ["cfgA", "cfgDraft"]);
  const partial = results.find((r) => r.id === "netAB");
  assert.match(partial.subtitle, /^2 nodes · 1 pipes$/);
  const none = (await a.get("/api/search?q=Plant%20p-b")).json.results;
  assert.equal(none.filter((r) => r.type === "asset").length, 0);
});

test("plant and pump station bundles carry their own energy records", async () => {
  const client = await h.signIn("managerA");
  const plant = (await client.get("/api/production/plant/p-a/bundle")).json;
  assert.deepEqual(plant.energyRecords.map((r) => [r.date, r.energy_kwh]), [["2026-01-01", 1200]]);
  const station = (await client.get("/api/transmission/pump-station/pump-shared/bundle")).json;
  assert.deepEqual(station.energyRecords.map((r) => [r.date, r.energy_kwh]), [["2026-01-01", 3400]]);
});

test("bundle users come from any portal in the company, with only public fields", async () => {
  const bundle = (await (await h.signIn("managerA")).get("/api/demand/city-gate/g-a/bundle")).json;
  assert.deepEqual(bundle.users, [{ id: h.ids.transmissionUser, name: "transmissionUser", email: "transmissionuser@test.local" }]);
  const records = (await (await h.signIn("gm")).get("/api/production/records?plant=p-a")).json;
  assert.equal(records[0].rows[0].approvedBy, "Twin");
});

test("lines without a system are GM-only", async () => {
  const lines = async (key) => ids((await (await h.signIn(key)).get("/api/transmission-lines")).json.lines);
  assert.deepEqual(await lines("managerA"), ["lineA"]);
  assert.deepEqual(await lines("gm"), ["lineA", "lineB", "lineNone"]);
});

// ── Registry writes ──────────────────────────────────────────────────────────

test("any role creates assets, and only the GM deletes them", async () => {
  const a = await h.signIn("managerA");
  const asset = { category: "pump", name: "New", asset_type: "Pumping station" };
  assert.equal((await a.post("/api/assets", asset)).status, 201);
  assert.equal((await a.delete("/api/assets/p-a")).status, 403);
  const gm = await h.signIn("gm");
  assert.equal((await gm.post("/api/assets", asset)).status, 201);
  assert.equal((await gm.delete("/api/assets/p-lone")).status, 204);
});

test("a new asset stays GM-only until it's connected", async () => {
  const gm = await h.signIn("gm");
  const { json } = await gm.post("/api/assets", { category: "pump", name: "New", asset_type: "Pumping station" });
  assert.equal((await (await h.signIn("managerA")).get(`/api/assets/${json.id}`)).status, 403);
});

test("asset updates need Manager rank and scope", async () => {
  assert.equal((await (await h.signIn("operatorA")).put("/api/assets/p-a", { name: "X" })).status, 403);
  const a = await h.signIn("managerA");
  assert.equal((await a.put("/api/assets/p-a", { name: "Renamed" })).status, 200);
  assert.equal((await a.put("/api/assets/p-b", { name: "X" })).status, 403);
  assert.equal((await a.put("/api/assets/nope", { name: "X" })).status, 404);
});

test("system creation is GM-only", async () => {
  assert.equal((await (await h.signIn("managerA")).post("/api/transmission-systems", { name: "S" })).status, 403);
  assert.equal((await (await h.signIn("gm")).post("/api/transmission-systems", { name: "S" })).status, 201);
});

test("lines are managed within scope", async () => {
  const a = await h.signIn("managerA");
  assert.equal((await a.post("/api/transmission-lines", { name: "L", systemId: "sysA" })).status, 201);
  assert.equal((await a.post("/api/transmission-lines", { name: "L", systemId: "sysB" })).status, 403);
  assert.equal((await a.post("/api/transmission-lines", { name: "L" })).status, 403);
  assert.equal((await a.post("/api/transmission-lines", { name: "L", systemId: "sysA", isBranch: true, branchName: "b", parentLineId: "lineB" })).status, 403);
  assert.equal((await a.delete("/api/transmission-lines/lineB")).status, 403);
  assert.equal((await a.delete("/api/transmission-lines/lineNone")).status, 403);
  assert.equal((await a.delete("/api/transmission-lines/nope")).status, 404);
  assert.equal((await a.delete("/api/transmission-lines/lineA")).status, 200);
});

// ── Networks ─────────────────────────────────────────────────────────────────

test("the network list hides inaccessible networks and other systems' counts", async () => {
  const b = await h.signIn("managerB");
  const { networks } = (await b.get("/api/networks")).json;
  assert.deepEqual(ids(networks), ["netAB", "netB"]);
  const partial = networks.find((n) => n.id === "netAB");
  assert.equal(partial.edgeCount, 1);
  assert.equal(partial.nodeCount, 2);
  assert.equal(partial.readOnly, true);
});

test("a partial view returns only visible pipes and is read-only", async () => {
  const doc = (await (await h.signIn("managerB")).get("/api/networks/netAB")).json;
  assert.equal(doc.readOnly, true);
  assert.equal(doc.partial, true);
  assert.deepEqual(doc.edges.map((e) => e.data.id), ["e5"]);
  assert.deepEqual(doc.nodes.map((n) => n.data.id).sort(), ["n-g-b", "n-pump-shared"]);
});

test("unassigned pipes are hidden from scoped users, and shown to the GM", async () => {
  const doc = (await (await h.signIn("managerA")).get("/api/networks/netLoose")).json;
  assert.deepEqual(doc.edges.map((e) => e.data.id), ["e6"]);
  assert.equal(doc.readOnly, true);
  const full = (await (await h.signIn("gm")).get("/api/networks/netLoose")).json;
  assert.equal(full.edges.length, 2);
  assert.equal(full.readOnly, false);
});

test("an Operator can edit an in-scope network but can't delete it", async () => {
  const op = await h.signIn("operatorA");
  const doc = (await op.get("/api/networks/netA")).json;
  assert.equal(doc.partial, false);
  assert.equal(doc.readOnly, false);
  const listed = (await op.get("/api/networks")).json.networks.find((n) => n.id === "netA");
  assert.equal(listed.canDelete, false);
  assert.equal((await op.delete("/api/networks/netA")).status, 403);
  assert.equal((await op.put("/api/networks/netAB", { name: "n" })).status, 403);
  assert.equal((await op.post("/api/networks", { name: "n" })).status, 400);
});

test("the library shows in-scope and unassigned assets, not other systems' assets", async () => {
  const loose = (await (await h.signIn("gm")).post("/api/assets", { category: "pump", name: "Loose", asset_type: "Pumping station" })).json;
  const op = await h.signIn("operatorA");
  const library = ids((await op.get("/api/assets?library=true&limit=5000")).json.assets);
  assert.ok(library.includes("p-a"));
  assert.ok(library.includes(loose.id));
  assert.ok(!library.includes("p-b"));
  const registry = ids((await op.get("/api/assets?limit=5000")).json.assets);
  assert.ok(!registry.includes(loose.id));
  assert.equal((await op.get(`/api/assets/${loose.id}`)).status, 403);
});

test("an Operator creates an asset and it joins the system once saved on a pipe", async () => {
  const op = await h.signIn("operatorA");
  const created = await op.post("/api/assets", { category: "pump", name: "Inserted", asset_type: "Pumping station" });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const { id } = created.json;
  assert.equal((await op.get(`/api/assets/${id}`)).status, 403);
  assert.ok(ids((await op.get("/api/assets?library=true&limit=5000")).json.assets).includes(id));

  const doc = (await op.get("/api/networks/netA")).json;
  const anchor = doc.edges[0].data ?? doc.edges[0];
  const nodes = [...doc.nodes, { id: "n-new", assetId: id, category: "pump" }];
  const edges = [...doc.edges, { id: "e-new", source: anchor.source, target: "n-new", meta: { specifications: { transmissionSystemId: "sysA" } } }];
  const saved = await op.put("/api/networks/netA", { nodes, edges });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal((await op.get(`/api/assets/${id}`)).status, 200);
  assert.equal((await (await h.signIn("managerA")).get(`/api/assets/${id}`)).status, 200);
  assert.equal((await op.delete(`/api/assets/${id}`)).status, 403);
  assert.equal((await op.put(`/api/assets/${id}`, { name: "X" })).status, 403);
  await (await h.signIn("gm")).delete(`/api/assets/${id}`);
  await h.companyDb.collection("networks").updateOne({ id: "netA" }, { $set: { nodes: doc.nodes, edges: doc.edges } });
});

test("an Operator can add a line in scope but can't delete one", async () => {
  const op = await h.signIn("operatorA");
  const created = await op.post("/api/transmission-lines", { name: "Op line", systemId: "sysA" });
  assert.equal(created.status, 201);
  assert.equal((await op.post("/api/transmission-lines", { name: "L", systemId: "sysB" })).status, 403);
  assert.equal((await op.delete(`/api/transmission-lines/${created.json.id}`)).status, 403);
  await h.companyDb.collection("transmissionLines").deleteOne({ id: created.json.id });
});

test("a Manager can't save a partial network view", async () => {
  const b = await h.signIn("managerB");
  const view = (await b.get("/api/networks/netAB")).json;
  assert.equal((await b.put("/api/networks/netAB", view)).status, 403);
  assert.equal((await h.companyDb.collection("networks").findOne({ id: "netAB" })).edges.length, 2);
});

test("a Manager can't delete a network they can't edit", async () => {
  const a = await h.signIn("managerA");
  assert.equal((await a.delete("/api/networks/netAB")).status, 403);
  assert.equal((await a.delete("/api/networks/netB")).status, 403);
  assert.equal((await a.delete("/api/networks/netA")).status, 204);
});

test("a Manager can't save a network that adds an out-of-scope pipe", async () => {
  const a = await h.signIn("managerA");
  const addPipe = { nodes: [node("p-a"), node("g-a", "handover_point")], edges: [pipe("x", "p-a", "g-a", "sysB")] };
  assert.equal((await a.put("/api/networks/netA", addPipe)).status, 403);
  assert.equal((await a.post("/api/networks", { name: "n", ...addPipe })).status, 403);
});

test("a Manager can't save an unassigned pipe", async () => {
  const a = await h.signIn("managerA");
  const body = { nodes: [node("p-a"), node("g-a", "handover_point")], edges: [pipe("x", "p-a", "g-a", null)] };
  assert.equal((await a.put("/api/networks/netA", body)).status, 403);
});

test("a Manager can't widen access by adding another system's asset", async () => {
  const a = await h.signIn("managerA");
  const body = { nodes: [node("p-a"), node("p-b")], edges: [pipe("x", "p-a", "p-b", "sysA")] };
  assert.equal((await a.put("/api/networks/netA", body)).status, 403);
  assert.equal((await a.post("/api/networks", { name: "n", ...body })).status, 403);
  // A bare element, as the scope loader also reads them.
  const bare = { nodes: [node("p-a"), { id: "n-x", assetId: "p-b" }], edges: [pipe("x", "p-a", "x", "sysA")] };
  assert.equal((await a.put("/api/networks/netA", bare)).status, 403);
});

test("the stored network is checked even when the body is harmless", async () => {
  const a = await h.signIn("managerA");
  assert.equal((await a.put("/api/networks/netB", { name: "Renamed" })).status, 403);
  assert.equal((await a.put("/api/networks/netAB", { nodes: [node("p-a"), node("g-a")], edges: [pipe("x", "p-a", "g-a", "sysA")] })).status, 403);
});

test("handover point names come from city gates", async () => {
  const rows = h.companyDb.collection("qualityRecords");
  await rows.insertOne({ id: "q-gate", plant_id: "p-a", handover_point_id: "g-a", sampling_datetime: "2026-01-01T00:00:00Z", submission_status: "approved" });
  const records = (await (await h.signIn("managerA")).get("/api/quality")).json;
  assert.equal(records.find((r) => r.id === "q-gate").handoverPointName, "Gate g-a");
  await rows.deleteOne({ id: "q-gate" });
});

test("a new handover point goes to city gates, and names are read from there", async () => {
  const gm = await h.signIn("gm");
  const created = await gm.post("/api/assets", { category: "handover_point", name: "New Gate", asset_type: "Handover point/city gate" });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.ok(await h.companyDb.collection("cityGates").findOne({ id: created.json.id }));
  assert.equal(await h.companyDb.collection("handover-points").countDocuments(), 0);
  assert.equal((await gm.delete(`/api/assets/${created.json.id}`)).status, 204);

  const rows = h.companyDb.collection("qualityRecords");
  await rows.insertOne({ id: "q-gate", plant_id: "p-a", handover_point_id: "g-a", sampling_datetime: "2026-01-01T00:00:00Z", submission_status: "approved" });
  const records = (await (await h.signIn("managerA")).get("/api/quality")).json;
  assert.equal(records.find((r) => r.id === "q-gate").handoverPointName, "Gate g-a");
  await rows.deleteOne({ id: "q-gate" });
});

test("a tank on another system can't be claimed through its other id", async () => {
  const tanks = h.companyDb.collection("tanks");
  const networks = h.companyDb.collection("networks");
  await tanks.insertOne({ id: "t-alias", StorageID: "s-alias", name: "Alias tank", status: "operational" });
  const netB = await networks.findOne({ id: "netB" });
  await networks.updateOne({ id: "netB" }, { $push: {
    nodes: { id: "n-alias", assetId: "s-alias", category: "tank" },
    edges: { id: "e-alias", source: "n-p-b", target: "n-alias", meta: { specifications: { transmissionSystemId: "sysB" } } },
  } });
  const a = await h.signIn("managerA");
  const body = { nodes: [node("p-a"), node("t-alias", "tank")], edges: [pipe("x", "p-a", "t-alias", "sysA")] };
  assert.equal((await a.put("/api/networks/netA", body)).status, 403);
  assert.equal((await a.post("/api/networks", { name: "n", ...body })).status, 403);
  await networks.updateOne({ id: "netB" }, { $set: { nodes: netB.nodes, edges: netB.edges } });
  await tanks.deleteOne({ id: "t-alias" });
});

test("a non-GM can't place an asset that doesn't exist", async () => {
  const body = { nodes: [node("p-a"), node("ghost")], edges: [pipe("x", "p-a", "ghost", "sysA")] };
  assert.equal((await (await h.signIn("managerA")).post("/api/networks", { name: "n", ...body })).status, 400);
});

test("nobody can save a blank network or remove every pipe from one", async () => {
  const gm = await h.signIn("gm");
  assert.equal((await gm.post("/api/networks", { name: "Blank", nodes: [], edges: [] })).status, 400);
  assert.equal((await gm.put("/api/networks/netA", { nodes: [], edges: [] })).status, 400);
  assert.equal((await gm.put("/api/networks/netA", { nodes: [node("p-a")], edges: [] })).status, 400);
  assert.equal((await (await h.signIn("managerA")).put("/api/networks/netA", { nodes: [], edges: [] })).status, 400);
  assert.equal((await h.companyDb.collection("networks").findOne({ id: "netA" })).edges.length, 2);
  assert.equal((await gm.put("/api/networks/netA", { description: "Renaming isn't a blank save" })).status, 200);
});

test("Publish shows as unavailable when the server would refuse a plan's assets", async () => {
  const plan = (await (await h.signIn("managerA")).get("/api/dispatch-plans/planStale")).json;
  assert.equal(plan.permissions.canPublish, false);
  const asGm = (await (await h.signIn("gm")).get("/api/dispatch-plans/planStale")).json;
  assert.equal(asGm.permissions.canPublish, true);
});

test("a Manager saves in-scope changes, and the result stays editable", async () => {
  const a = await h.signIn("managerA");
  const body = { name: "Mine", nodes: [node("p-a"), node("g-a", "handover_point")], edges: [pipe("x", "p-a", "g-a", "sysA")] };
  const created = await a.post("/api/networks", body);
  assert.equal(created.status, 201);
  assert.equal((await a.put(`/api/networks/${created.json.id}`, { name: "Mine 2" })).status, 200);
  assert.equal((await a.get(`/api/networks/${created.json.id}`)).json.readOnly, false);
});

test("a Manager gets a clear refusal for a save they couldn't reopen", async () => {
  const a = await h.signIn("managerA");
  assert.equal((await a.post("/api/networks", { name: "empty" })).status, 400);
  const body = { name: "loose", nodes: [node("p-a"), node("g-a"), node("t-a")], edges: [pipe("x", "p-a", "g-a", "sysA")] };
  assert.equal((await a.post("/api/networks", body)).status, 400);
});

test("the GM can save a network without pipes, and it stays GM-only", async () => {
  const gm = await h.signIn("gm");
  const created = await gm.post("/api/networks", { name: "Draft", nodes: [node("p-a")] });
  assert.equal(created.status, 201);
  assert.equal((await (await h.signIn("managerA")).get(`/api/networks/${created.json.id}`)).status, 403);
});

// ── Simulation ───────────────────────────────────────────────────────────────

test("simulation configs need the whole network", async () => {
  const a = await h.signIn("managerA");
  assert.deepEqual(ids((await a.get("/api/simulation-configs")).json.configs), ["cfgA", "cfgDraft"]);
  assert.equal((await a.get("/api/simulation-configs/cfgAB")).status, 403);
  assert.equal((await a.put("/api/simulation-configs/cfgAB", { name: "x" })).status, 403);
  assert.equal((await a.delete("/api/simulation-configs/cfgAB")).status, 403);
  assert.equal((await a.post("/api/simulation-configs/cfgAB/run", {})).status, 403);
  assert.equal((await a.post("/api/simulation-configs", { name: "x", networkId: "netAB" })).status, 403);
  assert.equal((await a.put("/api/simulation-configs/cfgA", { networkId: "netAB" })).status, 403);
  assert.equal((await a.post("/api/simulation-configs", { name: "x", networkId: "nope" })).status, 404);
  const ab = await h.signIn("managerAB");
  assert.equal((await ab.get("/api/simulation-configs/cfgAB")).status, 200);
});

test("a config with no network is visible only to its creator and the GM", async () => {
  assert.equal((await (await h.signIn("managerA")).get("/api/simulation-configs/cfgDraft")).status, 200);
  assert.equal((await (await h.signIn("gm")).get("/api/simulation-configs/cfgDraft")).status, 200);
  const op = await h.signIn("operatorA");
  assert.equal((await op.get("/api/simulation-configs/cfgDraft")).status, 403);
  assert.ok(!ids((await op.get("/api/simulation-configs")).json.configs).includes("cfgDraft"));
});

test("preview with an out-of-scope networkId returns 403", async () => {
  const a = await h.signIn("managerA");
  const res = await a.post("/api/simulation-configs/cfgA/run", { preview: true, networkId: "netAB" });
  assert.equal(res.status, 403);
  assert.equal((await a.post("/api/simulation-configs/cfgA/run", { preview: true, networkId: "netB" })).status, 403);
  assert.equal((await a.post("/api/simulation-configs/cfgA/run", { preview: true, networkId: "nope" })).status, 404);
});

test("an Operator can run a simulation and save decisions, and the plan records who ran it", async () => {
  const op = await h.signIn("operatorA");
  const run = await op.post("/api/simulation-configs/cfgA/run", {});
  assert.equal(run.status, 200, JSON.stringify(run.json));
  assert.equal(run.json.submitted_by, h.ids.operatorA);
  assert.equal(run.json.submitted_by_role, "dispatch_operator");
  assert.ok(run.json.submitted_at);
  assert.equal(run.json.networkId, "netA");
  assert.equal((await op.put(`/api/dispatch-plans/${run.json.id}/decisions`, {})).status, 200);
  const preview = await op.post("/api/simulation-configs/cfgA/run", { preview: true, networkId: "netA" });
  assert.equal(preview.status, 200);
});

test("plans follow their network, including plans with no stored networkId", async () => {
  const a = await h.signIn("managerA");
  assert.equal((await a.get("/api/dispatch-plans/planLegacy")).status, 200);
  assert.equal((await a.get("/api/dispatch-plans/planAB")).status, 403);
  assert.equal((await a.put("/api/dispatch-plans/planAB/decisions", {})).status, 403);
  await h.companyDb.collection("dispatchPlans").updateOne({ id: "planLegacy" }, { $unset: { network: "" } });
  assert.equal((await a.get("/api/dispatch-plans/planLegacy")).status, 200);
  assert.equal((await (await h.signIn("managerB")).get("/api/dispatch-plans/planLegacy")).status, 403);
});

test("an Operator can't publish", async () => {
  assert.equal((await (await h.signIn("operatorA")).post("/api/dispatch-plans/planLegacy/publish")).status, 403);
});

test("a plan an Operator runs stays a draft until a Manager publishes it", async () => {
  const op = await h.signIn("operatorA");
  const run = await op.post("/api/simulation-configs/cfgA/run", {});
  assert.equal(run.status, 200, JSON.stringify(run.json));
  assert.equal(run.json.status, "draft");
  assert.equal(run.json.permissions.canPublish, false);
  assert.equal((await op.post(`/api/dispatch-plans/${run.json.id}/publish`)).status, 403);

  const manager = await h.signIn("managerA");
  const seen = await manager.get(`/api/dispatch-plans/${run.json.id}`);
  assert.equal(seen.json.permissions.canPublish, true);
  const published = await manager.post(`/api/dispatch-plans/${run.json.id}/publish`);
  assert.equal(published.status, 200, JSON.stringify(published.json));

  const stored = await h.companyDb.collection("dispatchPlans").findOne({ id: run.json.id });
  assert.equal(stored.status, "published");
  assert.equal(stored.submitted_by, h.ids.operatorA);
  assert.equal(stored.published_by, h.ids.managerA);
});

test("a Manager can't publish a plan touching another system", async () => {
  assert.equal((await (await h.signIn("managerA")).post("/api/dispatch-plans/planAB/publish")).status, 403);
});

test("a Manager can't publish a plan a GM submitted", async () => {
  assert.equal((await (await h.signIn("managerA")).post("/api/dispatch-plans/planByGm/publish")).status, 403);
  assert.equal((await (await h.signIn("gm")).post("/api/dispatch-plans/planByGm/publish")).status, 200);
});

test("a plan writing to assets now out of scope can't be published by a Manager", async () => {
  assert.equal((await (await h.signIn("managerA")).post("/api/dispatch-plans/planStale/publish")).status, 403);
});

test("simultaneous publishes write once, and a failed publish returns to draft", async () => {
  const a = await h.signIn("managerA");
  const run = (await a.post("/api/simulation-configs/cfgA/run", {})).json;
  const plans = h.companyDb.collection("dispatchPlans");

  await plans.updateOne({ id: run.id }, { $set: { maintenanceVerdicts: [{ recordId: "m-a", assetId: "p-a", status: "rejected", decision: false }] } });
  assert.equal((await a.post(`/api/dispatch-plans/${run.id}/publish`)).status, 400);
  assert.equal((await plans.findOne({ id: run.id })).status, "draft");
  await plans.updateOne({ id: run.id }, { $set: { maintenanceVerdicts: [] } });

  const results = await Promise.all(Array.from({ length: 5 }, () => a.post(`/api/dispatch-plans/${run.id}/publish`)));
  assert.equal(results.filter((r) => r.status === 200).length, 1, results.map((r) => r.status).join());
  assert.equal(results.filter((r) => r.status === 400).length, 4);
  const stored = await plans.findOne({ id: run.id });
  assert.equal(stored.status, "published");
  assert.equal(stored.publishing_started_at, undefined);
});

test("a plan being published can't be edited, and a stale claim can be retried", async () => {
  const a = await h.signIn("managerA");
  const run = (await a.post("/api/simulation-configs/cfgA/run", {})).json;
  const plans = h.companyDb.collection("dispatchPlans");
  await plans.updateOne({ id: run.id }, { $set: { status: "publishing", publishing_started_at: new Date().toISOString() } });
  assert.equal((await a.put(`/api/dispatch-plans/${run.id}/decisions`, {})).status, 400);
  assert.equal((await a.post(`/api/dispatch-plans/${run.id}/publish`)).status, 400);
  await plans.updateOne({ id: run.id }, { $set: { publishing_started_at: "2020-01-01T00:00:00.000Z" } });
  assert.equal((await a.post(`/api/dispatch-plans/${run.id}/publish`)).status, 200);
});

test("publishing records the publisher, and published plans stay closed", async () => {
  const a = await h.signIn("managerA");
  const plan = (await a.get("/api/dispatch-plans/planLegacy")).json;
  assert.equal(plan.permissions.canPublish, true);
  assert.equal((await a.post("/api/dispatch-plans/planLegacy/publish")).status, 200);

  const stored = await h.companyDb.collection("dispatchPlans").findOne({ id: "planLegacy" });
  assert.equal(stored.published_by, h.ids.managerA);
  assert.ok(stored.published_at);
  const row = await h.companyDb.collection("productionInputs").findOne({ plant_id: "p-a", dispatch_plan_id: "planLegacy" });
  assert.equal(row.published_by, h.ids.managerA);

  assert.equal((await a.post("/api/dispatch-plans/planLegacy/publish")).status, 400);
  assert.equal((await a.put("/api/dispatch-plans/planLegacy/decisions", {})).status, 400);
});

// ── Desktop approvals ────────────────────────────────────────────────────────

test("an Operator can't approve", async () => {
  const op = await h.signIn("operatorA");
  assert.equal((await op.patch("/api/demand/d-a/desktop-approval", { status: "approved" })).status, 403);
  assert.equal((await op.patch("/api/production/maintenance/m-a/desktop-approval", { status: "approved" })).status, 403);
});

test("approvals check the stored record's asset, not the request", async () => {
  const a = await h.signIn("managerA");
  const res = await a.patch("/api/demand/d-b/desktop-approval", { status: "approved", plant_id: "g-a", systemId: "sysA" });
  assert.equal(res.status, 403);
  assert.equal((await a.patch("/api/production/maintenance/m-b/desktop-approval", { status: "approved" })).status, 403);
  assert.equal((await a.patch("/api/demand/nope/desktop-approval", { status: "approved" })).status, 404);
  assert.equal((await a.patch("/api/demand/d-a/desktop-approval", { status: "maybe" })).status, 400);
});

test("foreign submitted_by_role values are handled as operator-level", async () => {
  const a = await h.signIn("managerA");
  for (const id of ["d-a", "d-odd"]) {
    assert.equal((await a.patch(`/api/demand/${id}/desktop-approval`, { status: "approved" })).status, 200, id);
  }
});

test("an approval records the approver from the session", async () => {
  const a = await h.signIn("managerA");
  const res = await a.patch("/api/production/maintenance/m-a/desktop-approval", { status: "rejected", desktop_approved_by: "someone else" });
  assert.equal(res.status, 200);
  assert.equal(res.json.id, "m-a");
  assert.equal(res.json.desktop_approved_by, h.ids.managerA);
  assert.equal(res.json.desktop_approved_by_role, "dispatch_manager");
  assert.ok(res.json.desktop_approved_at);
});

// ── Audit logs ───────────────────────────────────────────────────────────────

test("changes are audited with the session's identity, tagged for this portal", async () => {
  const a = await h.signIn("managerA");
  await a.put("/api/assets/p-a", { name: "Renamed" });
  const entry = await h.companyDb.collection("auditLogs").findOne({ action: "asset_updated" });
  assert.equal(entry.user_id, h.ids.managerA);
  assert.equal(entry.metadata.portal, "dispatch");
  assert.equal(entry.metadata.user_role, "dispatch_manager");
  assert.deepEqual(entry.metadata.system_ids.sort(), ["sysA"]);
});

test("every audited action writes an entry", async () => {
  const gm = await h.signIn("gm");
  const manager = await h.signIn("managerA");
  await gm.post("/api/assets", { category: "pump", name: "N", asset_type: "Pumping station" });
  await gm.delete("/api/assets/p-lone");
  await gm.post("/api/transmission-systems", { name: "S" });
  const line = await manager.post("/api/transmission-lines", { name: "L", systemId: "sysA" });
  await manager.delete(`/api/transmission-lines/${line.json.id}`);
  const body = { name: "Mine", nodes: [node("p-a"), node("g-a")], edges: [pipe("x", "p-a", "g-a", "sysA")] };
  const net = await manager.post("/api/networks", body);
  await manager.put(`/api/networks/${net.json.id}`, { name: "Mine 2" });
  await manager.delete(`/api/networks/${net.json.id}`);
  await manager.delete("/api/simulation-configs/cfgDraft");
  await manager.post("/api/dispatch-plans/planLegacy/publish");
  await manager.patch("/api/demand/d-a/desktop-approval", { status: "approved" });
  const actions = await h.companyDb.collection("auditLogs").distinct("action", { "metadata.portal": "dispatch" });
  assert.deepEqual(actions.sort(), [
    "asset_created", "asset_deleted", "desktop_approved", "line_created", "line_deleted",
    "network_created", "network_deleted", "network_updated", "plan_published",
    "simulation_config_deleted", "system_created",
  ]);
});

test("there is no way to write an audit entry from the client", async () => {
  const gm = await h.signIn("gm");
  assert.equal((await gm.post("/api/audit-logs", { action: "forged" })).status, 404);
});

test("audit visibility: Operator 403, Manager by rank and scope, GM everything", async () => {
  const gm = await h.signIn("gm");
  const a = await h.signIn("managerA");
  const b = await h.signIn("managerB");
  await gm.put("/api/assets/p-a", { name: "By GM" });
  await a.put("/api/assets/p-a", { name: "By manager A" });
  await b.put("/api/assets/p-b", { name: "By manager B" });

  assert.equal((await (await h.signIn("operatorA")).get("/api/audit-logs")).status, 403);
  const seenByA = (await a.get("/api/audit-logs")).json.logs;
  assert.deepEqual(seenByA.map((l) => l.user_name), ["managerA"]);
  assert.equal((await gm.get("/api/audit-logs")).json.total, 5);
});

test("audit log clearing is GM-only and leaves other portals' entries in place", async () => {
  const gm = await h.signIn("gm");
  await gm.put("/api/assets/p-a", { name: "X" });
  assert.equal((await (await h.signIn("managerA")).delete("/api/audit-logs")).status, 403);
  const res = await gm.delete("/api/audit-logs");
  assert.equal(res.status, 200);
  assert.equal(res.json.deleted, 1);
  const left = await h.companyDb.collection("auditLogs").find({}).toArray();
  assert.deepEqual(left.map((l) => l.id ?? l.action).filter((v) => !String(v).startsWith("log-")).sort(), ["foreign-log", "legacy-log"]);
  assert.equal(left.filter((l) => l.action === "audit_logs_cleared").length, 1);
});
