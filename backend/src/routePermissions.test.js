import test from "node:test";
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { startHarness } from "./testing/authHelper.js";

// Every route and what it demands beyond a session. Adding a route without
// updating this list fails, so a new route can't be left unprotected by accident.
// `signed-in` routes enforce scope in their service; see docs/RBAC_GUIDE.md.
const EXPECTED = `
GET    /api/health public
POST   /api/auth/login public
POST   /api/hooks/registry public
POST   /api/auth/logout signed-in
GET    /api/auth/me signed-in
GET    /api/audit-logs view-audit
DELETE /api/audit-logs clear-audit
GET    /api/operations/overview signed-in
GET    /api/search signed-in
GET    /api/production/summary signed-in
GET    /api/production/records signed-in
GET    /api/demand/summary signed-in
GET    /api/demand/records signed-in
GET    /api/transmission/summary signed-in
GET    /api/transmission-systems signed-in
POST   /api/transmission-systems manage-systems
GET    /api/transmission-systems/library signed-in
GET    /api/transmission-systems/:id/network signed-in
GET    /api/transmission-lines signed-in
POST   /api/transmission-lines signed-in
DELETE /api/transmission-lines/:id manager
GET    /api/quality signed-in
GET    /api/economics signed-in
GET    /api/economics/plant/:id/bundle signed-in
GET    /api/assets signed-in
GET    /api/assets/registry-sync signed-in
POST   /api/assets/registry-sync manager
GET    /api/assets/:id signed-in
POST   /api/assets create-assets
PUT    /api/assets/:id manager
DELETE /api/assets/:id manage-assets
GET    /api/networks signed-in
GET    /api/networks/:id signed-in
POST   /api/networks signed-in
PUT    /api/networks/:id signed-in
DELETE /api/networks/:id manager
GET    /api/production/plants signed-in
GET    /api/transmission/pump-stations signed-in
GET    /api/production/plant/:id/bundle signed-in
GET    /api/transmission/pump-station/:id/bundle signed-in
GET    /api/demand/city-gates signed-in
GET    /api/demand/city-gate/:id/bundle signed-in
PATCH  /api/demand/:recordId/desktop-approval manager
GET    /api/production/outages/recent signed-in
PATCH  /api/production/maintenance/:recordId/desktop-approval manager
GET    /api/simulation-configs signed-in
GET    /api/simulation-configs/:id signed-in
POST   /api/simulation-configs signed-in
PUT    /api/simulation-configs/:id signed-in
DELETE /api/simulation-configs/:id signed-in
POST   /api/simulation-configs/:id/run signed-in
GET    /api/dispatch-plans/:id signed-in
PUT    /api/dispatch-plans/:id/decisions signed-in
POST   /api/dispatch-plans/:id/publish manager
`.trim().split("\n").map((line) => line.trim().split(/\s+/).join(" ")).sort();

let h;
before(async () => { h = await startHarness(); await h.reseed(); });
after(async () => { await h.stop(); });

const lines = (routes) => routes.map(({ method, path, access }) => `${method} ${path} ${access}`).sort();

test("every declared route matches the expected permission list", () => {
  assert.deepEqual(lines(h.manifest), EXPECTED);
});

test("nothing is registered on Express outside the declared list", () => {
  const registered = h.app._router.stack
    .filter((layer) => layer.route)
    .flatMap((layer) => Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${layer.route.path}`))
    .sort();
  assert.deepEqual(registered, h.manifest.map(({ method, path }) => `${method} ${path}`).sort());
});

test("every non-public route answers 401 without a session", async () => {
  for (const { method, path, access } of h.manifest) {
    if (access === "public") continue;
    const res = await h.request(method, path.replace(/:\w+/g, "x"), method === "GET" ? {} : { body: {} });
    assert.equal(res.status, 401, `${method} ${path}`);
  }
});

test("an unknown /api path is 401 without a session, 404 with one", async () => {
  assert.equal((await h.request("GET", "/api/nope")).status, 401);
  const gm = await h.signIn("gm");
  assert.equal((await gm.get("/api/nope")).status, 404);
});

test("only health stays open", async () => {
  assert.equal((await h.request("GET", "/api/health")).status, 200);
});
