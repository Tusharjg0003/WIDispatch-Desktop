import test from "node:test";
import assert from "node:assert/strict";

// db.js refuses to load without MONGODB_URI; these tests never connect.
process.env.MONGODB_URI ??= "mongodb://127.0.0.1:1/unused_by_unit_tests";
const { displayUrl, fetchRegistryAssets, registryConfig, registryDocToRow, syncAssets, syncsCompany } = await import("./assetRegistrySync.js");

const config = { url: "http://registry.test", key: "k_secret", company: "acme" };
const asset = (id, extra = {}) => ({ id, category: "pump", name: `Pump ${id}`, asset_type: "Pumping station", ...extra });

/** A fetch stub serving `pages` in turn; records the URLs and headers it was called with. */
function stubFetch(pages) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const page = pages[calls.length - 1];
    const status = page.status ?? 200;
    return { ok: status < 300, status, text: async () => JSON.stringify(page.body ?? page) };
  };
  return { fetchImpl, calls };
}

test("registryConfig needs the address, key and company, with or without /api/v1", () => {
  assert.equal(registryConfig({ ASSET_REGISTRY_API_URL: "http://x:4100", ASSET_REGISTRY_API_KEY: "k" }), null);
  assert.equal(registryConfig({ ASSET_REGISTRY_API_URL: "", ASSET_REGISTRY_API_KEY: "k", ASSET_REGISTRY_COMPANY: "c" }), null);
  for (const url of ["http://x:4100", "http://x:4100/", "http://x:4100/api/v1", "http://x:4100/api/v1/", "http://x:4100/api"]) {
    assert.deepEqual(
      registryConfig({ ASSET_REGISTRY_API_URL: url, ASSET_REGISTRY_API_KEY: " k ", ASSET_REGISTRY_COMPANY: " wtco " }),
      { url: "http://x:4100", key: "k", company: "wtco" }
    );
  }
});

test("syncsCompany is true only for the configured company", () => {
  assert.equal(syncsCompany("acme", config), true);
  assert.equal(syncsCompany("other", config), false);
  assert.equal(syncsCompany(undefined, config), false);
  assert.equal(syncsCompany("acme", null), false);
});

test("registryDocToRow drops the registry's bookkeeping and the category, and keeps the asset's fields", () => {
  const { category, fields } = registryDocToRow(asset("p1", {
    taxonomy_node_id: "pump.pumping_station", taxonomy: { nodeId: "pump.pumping_station" }, version: 7,
    created_by: "registry-user", updated_by: "registry-user", historyFrom: "2020-01-01", historyTo: "2026-01-01",
    pendingChanges: 2, _id: "mongo", source: "elsewhere", capacity: 1200, specifications: { design_capacity: 1200 },
    region: "Riyadh", custom_field: "kept",
  }));
  assert.equal(category, "pump");
  assert.deepEqual(fields, {
    id: "p1", name: "Pump p1", asset_type: "Pumping station", capacity: 1200,
    specifications: { design_capacity: 1200 }, region: "Riyadh", custom_field: "kept",
  });
});

test("registryDocToRow canonicalizes the asset type, as WIDispatch's own docs are", () => {
  assert.equal(registryDocToRow(asset("g", { category: "handover_point", asset_type: "City Gate" })).fields.asset_type, "Handover point/city gate");
  // A tank without a type gets its category's only type.
  assert.equal(registryDocToRow({ id: "t", category: "tank", name: "T" }).fields.asset_type, "Storage tank");
});

test("registryDocToRow skips what WIDispatch can't store, saying why", () => {
  assert.match(registryDocToRow(asset("x", { category: "valve" })).skip, /unknown category/);
  assert.match(registryDocToRow(asset("x", { asset_type: "Storage tank" })).skip, /not one WIDispatch supports/);
  assert.match(registryDocToRow(asset("", {})).skip, /no id/);
});

test("fetchRegistryAssets pages until the total, with the key as a Bearer token", async () => {
  const { fetchImpl, calls } = stubFetch([
    { assets: [asset("a"), asset("b")], total: 3 },
    { assets: [asset("c")], total: 3 },
  ]);
  const got = await fetchRegistryAssets(config, { fetchImpl });
  assert.deepEqual(got.map((a) => a.id), ["a", "b", "c"]);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /^http:\/\/registry\.test\/api\/v1\/assets\?limit=5000&offset=0$/);
  assert.match(calls[1].url, /offset=2$/);
  assert.equal(calls[0].headers.authorization, "Bearer k_secret");
});

test("fetchRegistryAssets refuses a list that changed while it was paged", async () => {
  // An asset inserted before page 2 shifts "b" onto it again: 3 unique ids are never seen.
  const { fetchImpl } = stubFetch([
    { assets: [asset("a"), asset("b")], total: 3 },
    { assets: [asset("b")], total: 3 },
  ]);
  await assert.rejects(fetchRegistryAssets(config, { fetchImpl }), /changed while it was read \(2 of 3/);
});

test("fetchRegistryAssets reports the registry's error and never the key", async () => {
  const { fetchImpl } = stubFetch([{ status: 401, body: { error: { message: "Unknown or revoked API key" } } }]);
  await assert.rejects(fetchRegistryAssets(config, { fetchImpl }), (err) => {
    assert.match(err.message, /answered 401: Unknown or revoked API key/);
    assert.ok(!err.message.includes("k_secret"));
    return true;
  });
  const down = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED") }); };
  await assert.rejects(fetchRegistryAssets(config, { fetchImpl: down }), /Could not reach the Asset Registry at http:\/\/registry\.test: connect ECONNREFUSED/);
  const { fetchImpl: odd } = stubFetch([{ items: [] }]);
  await assert.rejects(fetchRegistryAssets(config, { fetchImpl: odd }), /expected shape/);
});

test("syncAssets does nothing when the registry isn't configured", async () => {
  assert.deepEqual(await syncAssets({ config: null }), { skipped: "not configured" });
});

test("displayUrl never shows credentials put in the address", () => {
  assert.equal(displayUrl("https://svc:hunter2@registry.example.org/"), "https://registry.example.org");
  assert.equal(displayUrl("http://127.0.0.1:4100"), "http://127.0.0.1:4100");
  assert.equal(displayUrl("not a url"), "the configured address");
});

test("an unreachable registry's error leaves out the credentials in its address", async () => {
  const down = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED") }); };
  await assert.rejects(
    fetchRegistryAssets({ ...config, url: "http://svc:hunter2@registry.test" }, { fetchImpl: down }),
    (err) => { assert.ok(!err.message.includes("hunter2"), err.message); assert.match(err.message, /http:\/\/registry\.test/); return true; }
  );
});

test("registryConfig drops credentials from the address, so no request or error carries them", () => {
  const c = registryConfig({ ASSET_REGISTRY_API_URL: "https://svc:hunter2@registry.example.org/api/v1", ASSET_REGISTRY_API_KEY: "k", ASSET_REGISTRY_COMPANY: "c" });
  assert.equal(c.url, "https://registry.example.org");
});

test("an underlying error that repeats a credentialed address is scrubbed", async () => {
  // What Node's fetch says about such an address.
  const refuse = async (url) => { throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${url}`); };
  await assert.rejects(
    fetchRegistryAssets({ ...config, url: "http://svc:hunter2@registry.test" }, { fetchImpl: refuse }),
    (err) => { assert.ok(!err.message.includes("hunter2"), err.message); assert.ok(!err.message.includes("svc@"), err.message); return true; }
  );
});
