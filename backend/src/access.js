import { canAccessAsset, canAccessSystem, canManageSystems, getAccessibleAssets } from "./rbac.js";
import { forbidden, notFound } from "./httpErrors.js";

// Asset-collection names, including the tank's CSV-era id field.
const ASSET_LOOKUPS = [
  { collection: "plants", query: (id) => ({ id }) },
  { collection: "pumps", query: (id) => ({ id }) },
  { collection: "cityGates", query: (id) => ({ id }) },
  { collection: "tanks", query: (id) => ({ $or: [{ id }, { StorageID: id }] }) },
];

export const systemsOfAsset = (ctx, assetId) => ctx.assetSystems.get(String(assetId)) ?? [];

/** An asset's systems as the user may see them, so a shared asset doesn't reveal the others. */
export const visibleSystemIds = (ctx, assetId) =>
  systemsOfAsset(ctx, assetId).filter((id) => canAccessSystem(ctx.user, id));

/** Ids the user can reach, or null for the GM (no filter needed). */
export function scopedAssetIds(ctx) {
  return canManageSystems(ctx.user) ? null : getAccessibleAssets(ctx.user, ctx.assetSystems);
}

/** Mongo match fragment limiting `field` to the user's assets. */
export function scopeMatch(ctx, field = "plant_id") {
  const ids = scopedAssetIds(ctx);
  return ids === null ? {} : { [field]: { $in: ids } };
}

/** Row filter for code that has already loaded documents. */
export function assetInScope(ctx) {
  const ids = scopedAssetIds(ctx);
  if (ids === null) return () => true;
  const set = new Set(ids);
  return (id) => set.has(String(id));
}

async function assetExists(db, id) {
  for (const { collection, query } of ASSET_LOOKUPS) {
    if (await db.collection(collection).findOne(query(id), { projection: { _id: 1 } })) return true;
  }
  return false;
}

/** 404 for an id that doesn't exist, 403 for one that's out of scope. */
export async function assertAssetAccess(ctx, id) {
  if (canAccessAsset(ctx.user, systemsOfAsset(ctx, id))) {
    if (canManageSystems(ctx.user) && !(await assetExists(ctx.db, id))) throw notFound("Asset not found");
    return;
  }
  if (!(await assetExists(ctx.db, id))) throw notFound("Asset not found");
  throw forbidden("This asset is outside your transmission systems");
}

/** Validates a record filter's optional `plant` before any aggregation. */
export async function assertPlantFilter(ctx, filters) {
  if (filters?.plant) await assertAssetAccess(ctx, filters.plant);
}
