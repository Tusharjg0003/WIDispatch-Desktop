import { assertAssetAccess, scopeMatch, visibleSystemIds } from "./access.js";
import { decideDesktopApproval } from "./desktopApproval.js";
import { deriveDataStatus } from "./production.js";
import { publicUsersForRecords } from "./userLookup.js";

const CITY_GATE_PROJECTION = {
  _id: 0,
  id: 1, external_id: 1, name: 1, asset_name_ar: 1, entity: 1, entity_type: 1,
  activity: 1, asset_type: 1, region: 1, cluster: 1, governorate: 1, city: 1,
  latitude: 1, longitude: 1, status: 1, capacity: 1,
  commissioning_date: 1, decommissioning_date: 1, specifications: 1,
};

// Pure: fold demand + quality dates into Map<plant_id, latestIsoDate|null>.
export function foldLatestDates(demandDates, qualDates) {
  const dataMap = new Map();
  for (const r of demandDates) {
    const cur = dataMap.get(r.plant_id) ?? null;
    if (r.date && (cur == null || r.date > cur)) dataMap.set(r.plant_id, r.date);
    else if (!dataMap.has(r.plant_id)) dataMap.set(r.plant_id, cur);
  }
  for (const r of qualDates) {
    const iso = r.sampling_datetime ? String(r.sampling_datetime).slice(0, 10) : null;
    const cur = dataMap.get(r.plant_id) ?? null;
    if (iso && (cur == null || iso > cur)) dataMap.set(r.plant_id, iso);
    else if (!dataMap.has(r.plant_id)) dataMap.set(r.plant_id, cur);
  }
  return dataMap;
}

export async function listCityGates(ctx) {
  const { db } = ctx;
  const [cityGates, demandDates, qualDates] = await Promise.all([
    db.collection("cityGates").find(scopeMatch(ctx, "id"), { projection: CITY_GATE_PROJECTION }).toArray(),
    db.collection("demandInputs").find(scopeMatch(ctx), { projection: { _id: 0, plant_id: 1, date: 1 } }).toArray(),
    db.collection("qualityRecords").find(scopeMatch(ctx), { projection: { _id: 0, plant_id: 1, sampling_datetime: 1 } }).toArray(),
  ]);
  const dataMap = foldLatestDates(demandDates, qualDates);
  return cityGates.map((g) => deriveDataStatus(g, dataMap));
}

export async function getCityGateBundle(ctx, id) {
  const { db } = ctx;
  const cityGate = await db.collection("cityGates").findOne({ id }, { projection: CITY_GATE_PROJECTION });
  if (!cityGate) {
    const err = new Error("City gate not found");
    err.statusCode = 404;
    throw err;
  }
  await assertAssetAccess(ctx, id);

  const [demandInputs, qualityRecords, maintenanceRecordRows, outages, qualityLimitRows, capacityRows] =
    await Promise.all([
      db.collection("demandInputs").find({ plant_id: id, submission_status: "approved" }, { projection: { _id: 0 } }).toArray(),
      db.collection("qualityRecords").find({ plant_id: id }, { projection: { _id: 0 } }).toArray(),
      db.collection("maintenanceRecords").find({ plant_id: id }).toArray(),
      db.collection("outages").find({ plant_id: id }, { projection: { _id: 0 } }).toArray(),
      db.collection("qualityLimits").find({ plant_id: id }, { projection: { _id: 0 } }).sort({ effective_from: -1 }).toArray(),
      db.collection("contractedCapacity").find({ plant_id: id }, { projection: { _id: 0 } }).sort({ effective_from: -1 }).toArray(),
    ]);

  const maintenanceRecords = maintenanceRecordRows.map(({ _id, ...row }) => ({ id: String(_id), ...row }));

  const qualityLimits = {};
  for (const row of qualityLimitRows) {
    const key = row.parameter;
    if (!key || qualityLimits[key]) continue;
    qualityLimits[key] = { min: row.min ?? undefined, max: row.max ?? undefined };
  }

  const users = await publicUsersForRecords(ctx, [...demandInputs, ...maintenanceRecords, ...outages, ...qualityRecords]);

  return { cityGate, systemIds: visibleSystemIds(ctx, id), demandInputs, qualityRecords, maintenanceRecords, outages, qualityLimits, contractedCapacities: capacityRows, users };
}

// Record the desktop approve/reject decision on a demand record, preserving the
// business `id` in the returned document so the client can reconcile.
export async function updateDemandDesktopApproval(ctx, recordId, status) {
  const { _id, ...row } = await decideDesktopApproval(ctx, {
    collection: "demandInputs",
    recordId,
    status,
    label: "Demand record",
  });
  return row;
}
