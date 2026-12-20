// Pull assets from the Asset Registry once and print what changed.
//   npm run db:pull-assets
// Needs ASSET_REGISTRY_API_URL, ASSET_REGISTRY_API_KEY and ASSET_REGISTRY_COMPANY
// in the repo-root .env.local (db.js loads it), as the API's timer does.
import { closeDb } from "../db.js";
import { describeSyncResult, registryConfig, syncAssets } from "../assetRegistrySync.js";

if (!registryConfig()) {
  console.error("Set ASSET_REGISTRY_API_URL, ASSET_REGISTRY_API_KEY and ASSET_REGISTRY_COMPANY (in .env.local) first");
  process.exit(1);
}
try {
  const result = await syncAssets();
  console.log(describeSyncResult(result));
  for (const { id, reason } of result.skippedAssets ?? []) console.log(`  not stored: ${id}: ${reason}`);
} catch (err) {
  console.error(`Pull failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
