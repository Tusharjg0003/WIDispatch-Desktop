import test from "node:test";
import assert from "node:assert/strict";
import { buildEnergyRows, computeEnergyStats, energyRowsToCsv } from "./energyRecords.js";

const records = [
  { date: "2026-12-01", energy_kwh: 100 },
  { date: "2026-12-03", energy_kwh: 300, comments: "Meter, checked", submitted_by: "u1" },
  { date: "2026-12-05", energy_kwh: 200 },
];

test("buildEnergyRows: both range ends are included, newest first", () => {
  assert.deepEqual(buildEnergyRows(records, { startDate: "2026-12-03", endDate: "2026-12-05" }).map((r) => r.date), ["2026-12-05", "2026-12-03"]);
  assert.equal(buildEnergyRows(records).length, 3);
  assert.deepEqual(buildEnergyRows(undefined), []);
});

test("computeEnergyStats: averages over recorded days only", () => {
  const stats = computeEnergyStats(records);
  assert.equal(stats.total, 600);
  assert.equal(stats.average, 200);
  assert.equal(stats.peak.date, "2026-12-03");
  assert.deepEqual(computeEnergyStats([]), { days: 0, total: 0, average: 0, peak: null });
});

test("energyRowsToCsv: names the user and escapes remarks", () => {
  const csv = energyRowsToCsv([records[1]], (ref) => (ref === "u1" ? "Sara" : "N/A"));
  assert.match(csv, /Energy \(kWh\)/);
  assert.match(csv, /2026-12-03,300,"Meter, checked",Sara,N\/A/);
});
