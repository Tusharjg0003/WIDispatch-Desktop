import test from "node:test";
import assert from "node:assert/strict";
import { buildEnergyChartData } from "./energyChartData.js";

const now = new Date(2026, 11, 20, 9);

test("buildEnergyChartData: 30 days ending yesterday", () => {
  const data = buildEnergyChartData([], now);
  assert.equal(data.length, 30);
  assert.equal(data[0].isoDate, "2026-11-20");
  assert.equal(data.at(-1).isoDate, "2026-12-19");
});

test("buildEnergyChartData: missing days are null and a recorded zero stays zero", () => {
  const data = buildEnergyChartData([
    { date: "2026-12-19", energy_kwh: 1200 },
    { date: "2026-12-18", energy_kwh: 0 },
    { date: "2026-01-01", energy_kwh: 999 },
  ], now);
  assert.deepEqual(data.slice(-3).map((row) => row.energy), [null, 0, 1200]);
  assert.equal(data.filter((row) => row.energy != null).length, 2);
});
