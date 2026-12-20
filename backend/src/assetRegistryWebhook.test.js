import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

// The Asset Registry's webhook: a signed "assets changed" that starts a pull.
// The route is answered before any session or database lookup, so these tests
// need no MongoDB (db.js only refuses to load without a URI).
process.env.MONGODB_URI ??= "mongodb://127.0.0.1:1/unused_by_unit_tests";
const { createApp } = await import("./server.js");
const { createSyncTrigger, verifyRegistryWebhook, wantsPull } = await import("./assetRegistryWebhook.js");

const SECRET = "whsec_test";
const sign = (ts, body, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`;
const NOW = 1_800_000_000_000;
const TS = String(NOW / 1000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = { log() {}, error() {} };

test("a delivery signed with the secret, within 5 minutes, is accepted", () => {
  const body = '{"type":"asset.updated"}';
  assert.equal(verifyRegistryWebhook({ secret: SECRET, timestamp: TS, signature: sign(TS, body), body, now: NOW }), null);
});

test("a wrong signature, secret, body or stale timestamp is refused", () => {
  const body = '{"type":"asset.updated"}';
  const check = (o) => verifyRegistryWebhook({ secret: SECRET, timestamp: TS, signature: sign(TS, body), body, now: NOW, ...o });
  assert.match(check({ body: '{"type":"asset.created"}' }), /signature/);
  assert.match(check({ signature: sign(TS, body, "other") }), /signature/);
  assert.match(check({ signature: undefined }), /signature/);
  assert.match(check({ signature: "sha256=short" }), /signature/);
  assert.match(check({ now: NOW + 301_000 }), /timestamp/);
  assert.match(check({ now: NOW - 301_000 }), /timestamp/);
  assert.match(check({ timestamp: "soon" }), /timestamp/);
});

test("asset events ask for a pull; ping and history.imported don't", () => {
  for (const type of ["asset.created", "asset.updated", "asset.retired", "asset.restored", "asset.details_updated", "assets.changed"]) {
    assert.equal(wantsPull({ type }), true, type);
  }
  assert.equal(wantsPull({ type: "ping" }), false);
  assert.equal(wantsPull({ type: "history.imported" }), false);
});

test("requests in a burst start one sync", async () => {
  let runs = 0;
  const trigger = createSyncTrigger({ run: async () => { runs += 1; return {}; }, delayMs: 20, log: quiet });
  for (let i = 0; i < 5; i++) trigger.request();
  await wait(60);
  assert.equal(runs, 1);
  await trigger.stop();
});

test("a request during a sync runs one more after it", async () => {
  let runs = 0;
  let release;
  const trigger = createSyncTrigger({
    run: async () => { runs += 1; if (runs === 1) await new Promise((r) => { release = r; }); return {}; },
    delayMs: 10, log: quiet,
  });
  trigger.request();
  await wait(30);
  trigger.request();
  trigger.request();
  release();
  await wait(60);
  assert.equal(runs, 2);
  await trigger.stop();
});

test("a sync skipped because the timer's run holds the lease is tried again", async () => {
  const results = [{ skipped: "already running" }, {}];
  let runs = 0;
  const trigger = createSyncTrigger({ run: async () => results[runs++], delayMs: 10, log: quiet });
  trigger.request();
  await wait(80);
  assert.equal(runs, 2);
  await trigger.stop();
});

test("a failed sync is logged and does not stop later ones", async () => {
  let runs = 0;
  const errors = [];
  const trigger = createSyncTrigger({ run: async () => { runs += 1; if (runs === 1) throw new Error("down"); return {}; }, delayMs: 10, log: { log() {}, error: (m) => errors.push(m) } });
  trigger.request();
  await wait(40);
  trigger.request();
  await wait(40);
  assert.equal(runs, 2);
  assert.match(errors[0], /down/);
  await trigger.stop();
});

async function withServer(env, fn) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const requests = [];
  const { app } = createApp({ registrySyncTrigger: { request: () => requests.push(1), stop: async () => {} } });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    await fn(`http://127.0.0.1:${server.address().port}/api/hooks/registry`, requests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const CONFIGURED = {
  REGISTRY_WEBHOOK_SECRET: SECRET, ASSET_REGISTRY_API_URL: "http://registry.test",
  ASSET_REGISTRY_API_KEY: "swr_x", ASSET_REGISTRY_COMPANY: "acme",
};
const post = (url, body, { ts = String(Math.floor(Date.now() / 1000)), signature } = {}) => fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", "x-webhook-id": "1", "x-webhook-timestamp": ts, "x-webhook-signature": signature ?? sign(ts, body) },
  body,
});

test("POST /api/hooks/registry: a signed asset event answers 204 and asks for a sync, with no session", async () => {
  await withServer(CONFIGURED, async (url, requests) => {
    const res = await post(url, JSON.stringify({ id: "7", type: "asset.updated", assetId: "A", fetch: ["/api/v1/assets/A"] }));
    assert.equal(res.status, 204);
    assert.equal(requests.length, 1);
  });
});

test("POST /api/hooks/registry: ping and history.imported answer 204 without a sync", async () => {
  await withServer(CONFIGURED, async (url, requests) => {
    assert.equal((await post(url, JSON.stringify({ id: "8", type: "ping", fetch: [] }))).status, 204);
    assert.equal((await post(url, JSON.stringify({ id: "9", type: "history.imported", data: { assetIds: ["A"] } }))).status, 204);
    assert.equal(requests.length, 0);
  });
});

test("POST /api/hooks/registry: a bad signature answers 401 and syncs nothing", async () => {
  await withServer(CONFIGURED, async (url, requests) => {
    const res = await post(url, '{"type":"asset.updated"}', { signature: "sha256=" + "0".repeat(64) });
    assert.equal(res.status, 401);
    assert.equal(requests.length, 0);
  });
});

test("POST /api/hooks/registry: without a secret or the registry settings it answers 503", async () => {
  for (const missing of ["REGISTRY_WEBHOOK_SECRET", "ASSET_REGISTRY_API_KEY", "ASSET_REGISTRY_COMPANY"]) {
    await withServer({ ...CONFIGURED, [missing]: "" }, async (url, requests) => {
      assert.equal((await post(url, '{"type":"asset.updated"}')).status, 503, missing);
      assert.equal(requests.length, 0);
    });
  }
});
