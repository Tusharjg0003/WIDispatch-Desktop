import { assertAssetAccess, scopeMatch, visibleSystemIds } from "./access.js";
import { publicUsersForRecords } from "./userLookup.js";

const PUMP_PROJECTION = {
  _id: 0,
  id: 1, external_id: 1, name: 1, asset_name_ar: 1, entity: 1, entity_type: 1,
  activity: 1, asset_type: 1, region: 1, cluster: 1, governorate: 1, city: 1,
  latitude: 1, longitude: 1, status: 1,
  commissioning_date: 1, decommissioning_date: 1, specifications: 1,
};

export async function listPumpStations(ctx) {
  return ctx.db.collection("pumps").find(scopeMatch(ctx, "id"), { projection: PUMP_PROJECTION }).toArray();
}

export async function getPumpStationBundle(ctx, id) {
  const { db } = ctx;
  const pumpStation = await db.collection("pumps").findOne({ id }, { projection: PUMP_PROJECTION });
  if (!pumpStation) {
    const err = new Error("Pump station not found");
    err.statusCode = 404;
    throw err;
  }
  await assertAssetAccess(ctx, id);

  const [maintenanceRecordRows, outages, energyRecords] = await Promise.all([
    db.collection("maintenanceRecords").find({ plant_id: id }).toArray(),
    db.collection("outages").find({ plant_id: id }, { projection: { _id: 0 } }).toArray(),
    db.collection("PumpEnergyRecords").find({ plant_id: id }, { projection: { _id: 0 } })
      .sort({ date: -1 }).toArray(),
  ]);

  const maintenanceRecords = maintenanceRecordRows.map(({ _id, ...row }) => ({
    id: String(_id),
    ...row,
  }));
  const users = await publicUsersForRecords(ctx, [...maintenanceRecords, ...outages, ...energyRecords]);

  return {
    pumpStation,
    systemIds: visibleSystemIds(ctx, id),
    maintenanceRecords,
    outages,
    energyRecords,
    users,
  };
}
