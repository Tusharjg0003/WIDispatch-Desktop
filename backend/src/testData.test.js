import test from "node:test";
import assert from "node:assert/strict";
import { FUTURE_DAYS, INPUT_COLLECTIONS, PAST_DAYS, TEST_SOURCE, buildTestInputs, seededRandom } from "./testData.js";

const TODAY = new Date("2026-12-21T10:00:00Z");
const assets = {
  plants: [
    { id: "plant-1", name: "Desal 1", asset_type: "Seawater desalination", region: "Makkah", latitude: 21.5, longitude: 39.2, status: "operational", specifications: { design_capacity: 100_000, ccr: 900_000 } },
    { id: "plant-planned", name: "Planned", asset_type: "Water purification", region: "Riyadh", status: "planned" },
  ],
  cityGates: [
    { id: "gate-near", name: "Near", region: "Makkah", latitude: 21.6, longitude: 39.3, status: "operational", capacity: 80_000 },
    { id: "gate-far", name: "Far", region: "Riyadh", latitude: 24.7, longitude: 46.7, status: "operational" },
    { id: "gate-retired", name: "Retired", status: "decommissioned", active: false },
  ],
  pumps: [{ id: "pump-1", name: "Pump", status: "operational", specifications: { design_capacity: 50_000 } }],
};
const users = {
  production: { id: "u-prod", role: "production_gm" },
  demand: { id: "u-dem", role: "distribution_gm" },
  transmission: { id: "u-tr", role: "transmission_gm" },
  economic: { id: "u-eco", role: "commercial_gm" },
};
const build = (o = {}) => buildTestInputs({ assets, users, today: TODAY, ...o });

test("the same seed gives the same data", () => {
  assert.deepEqual(build(), build());
  assert.notDeepEqual(build({ seed: 1 }).demandInputs[0].required_m3, build({ seed: 2 }).demandInputs[0].required_m3);
  const r = seededRandom(7);
  for (let i = 0; i < 100; i++) { const v = r(); assert.ok(v >= 0 && v < 1); }
});

test("every collection a reset clears is returned, and every document is tagged as test data", () => {
  const out = build();
  assert.deepEqual(Object.keys(out).sort(), [...INPUT_COLLECTIONS].sort());
  for (const [name, docs] of Object.entries(out)) {
    for (const d of docs) {
      assert.equal(d.data_source, TEST_SOURCE, name);
      if (name !== "bundles") assert.match(d.id, /^test-/, name);
    }
  }
});

test("daily production and demand cover the last 90 days and the next 30, for assets in service only", () => {
  const out = build();
  const span = PAST_DAYS + FUTURE_DAYS + 1;
  assert.equal(out.productionInputs.length, span, "the planned plant gets none");
  assert.deepEqual(new Set(out.demandInputs.map((d) => d.plant_id)), new Set(["gate-near", "gate-far"]));
  assert.equal(out.demandInputs.length, 2 * span);
  const dates = out.productionInputs.map((d) => d.date).sort();
  assert.equal(dates[0], "2026-09-22");
  assert.equal(dates.at(-1), "2027-01-20");
  // History has actuals; plans ahead have only what is required.
  for (const d of out.productionInputs) {
    if (d.date <= "2026-12-21") assert.ok(d.actual_m3 > 0);
    else assert.equal(d.actual_m3, null);
    assert.ok(d.required_m3 > 0 && d.required_m3 <= 100_000, "within the plant's capacity");
  }
});

test("production names the nearest city gate; values follow the asset's capacity", () => {
  const out = build();
  assert.ok(out.productionInputs.every((d) => d.handover_point_id === "gate-near"));
  const near = out.demandInputs.filter((d) => d.plant_id === "gate-near");
  assert.ok(near.every((d) => d.required_m3 < 80_000 * 0.85 * 1.07 * 1.03 + 100), "a share of the gate's capacity");
  assert.equal(out.financialEntries[0].ccr, 900_000, "the registry's own cost figure is used");
});

test("history is approved; the latest days and plans ahead leave work in the approval queues", () => {
  const out = build();
  const old = out.demandInputs.filter((d) => d.date < "2026-12-01");
  assert.ok(old.filter((d) => d.submission_status === "approved").length / old.length > 0.9);
  const statuses = new Set(out.demandInputs.map((d) => d.submission_status));
  assert.ok(statuses.has("submitted"));
  const approved = out.demandInputs.find((d) => d.submission_status === "approved");
  assert.equal(approved.submitted_by, "u-dem");
  assert.equal(approved.approved_by, "u-dem");
  const draft = out.demandInputs.concat(out.productionInputs).find((d) => d.submission_status === "draft");
  if (draft) assert.equal(draft.submitted_by, null);
});

test("pumps get energy for the last 30 days; bundles group plants by region", () => {
  const out = build();
  assert.equal(out.PumpEnergyRecords.length, 30);
  assert.ok(out.PumpEnergyRecords.every((d) => d.plant_id === "pump-1" && d.date <= "2026-12-21"));
  assert.deepEqual(out.bundles.map((b) => [b.name, b.plantIds]), [["Makkah", ["plant-1"]]]);
});

test("without submitters or capacities it still builds, with nulls where nothing is known", () => {
  const out = buildTestInputs({ assets: { plants: [{ id: "p", status: "operational" }], cityGates: [{ id: "g" }], pumps: [] }, today: TODAY });
  assert.ok(out.productionInputs.every((d) => d.required_m3 > 0 && d.submitted_by === null));
  assert.ok(out.demandInputs.every((d) => d.required_m3 > 0));
});
