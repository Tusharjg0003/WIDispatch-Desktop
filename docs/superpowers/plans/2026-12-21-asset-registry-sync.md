# WIDispatch Desktop ← Asset Registry connection

## Context
WIPlan (`~/Projects/WIPlan_V2`) already pulls its assets from the SWIIMS Asset Registry (`~/Projects/swiims-asset-registry`) using a read-only API key: on an hourly timer, on "Pull now", and when the registry's signed webhook says something changed. Registry assets are read-only in WIPlan, and its own assets stay editable, with a Registry / WIPlan-only badge on each. WIDispatch Desktop (`~/dev/WIDispatch-Desktop`) has no connection yet. Its assets live only in its company Mongo database (`wd_wtco`: 10 plants, 105 pumps, 10 city gates, 10 tanks, with ids like `citygate-001`). The goal is to connect WIDispatch to the registry the same way, so registry assets (plants, pumps, city gates, tanks) show up in WIDispatch and stay current.

What the user decided:
- **Keep both, like WIPlan.** Registry assets are added and tagged `source: "registry"`. WIDispatch's existing assets are kept as WIDispatch-only. A registry asset with the same id takes over that doc. Nothing is deleted. A registry asset that disappears from the registry is retired (`active:false`, `status:"decommissioned"`).
- **Assets only.** No history copy. `history.imported` events are acknowledged and ignored.
- **Registry assets are read-only.** WIDispatch-only assets stay editable, and new ones can still be created.

My calls (correct any):
- **Where the docs go:** registry assets go into the same four collections (`plants`, `pumps`, `cityGates`, `tanks`), because the Demand tab, the dispatch engine and the Network Builder palette already read those.
- **Which company:** WIDispatch keeps each company in its own database. A new env var `ASSET_REGISTRY_COMPANY` (e.g. `wtco`) names the company that receives the registry's assets. The sync is off unless URL, key and company are all set.
- **Locking:** Mongo has no advisory lock, so a lease on a singleton `assetRegistrySync` state doc stops two runs from overlapping.
- **Visibility:** new registry assets follow the existing transmission-system RBAC (`access.js`). They appear in the library for placing on the canvas, and in scoped lists once a network puts them in a system. No RBAC change.

## Backend (`backend/src/`)
1. **`assetRegistrySync.js` (new):** a port of WIPlan's `backend/src/assetRegistrySync.js`, with Mongo storage in place of Postgres.
   - Reuse as-is: `registryConfig` (also reads `ASSET_REGISTRY_COMPANY`), `getPage` / `fetchRegistryAssets` (paging with `limit=5000`, 30 s timeout, refuses a list that changes mid-read), `REGISTRY_ONLY_KEYS` stripping, and `startAssetRegistrySync` (unref'd setTimeout chain, `ASSET_REGISTRY_SYNC_MINUTES`, default 60).
   - `registryDocToRow(doc)`: strip the registry-only keys, check the category against `ASSET_CATEGORIES` (from `assetRegistry.js`), and run `normalizeAllowedAsset` from WIDispatch's `assetTypes.js`. Skip unknown categories or types and count them.
   - `syncAssets()`:
     1. Take the lease: `findOneAndUpdate` on `assetRegistrySync` where `lockedUntil < now`.
     2. Throw if the registry returned 0 assets.
     3. For each category, run a `bulkWrite` of `updateOne({id}, {$set: {...doc, source:"registry", registry_synced_at}}, {upsert:true})`. Tanks match on `{$or:[{id},{StorageID:id}]}`. Before the upsert, count which ids are new and which take over a WIDispatch doc. `modifiedCount` gives the updated count.
     4. Delete a `source:"registry"` doc with the same id from any *other* category collection, in case its category changed.
     5. Retire `source:"registry"` docs whose id is not in the list.
     6. Save `last_*`, `lastCounts` and `lastChangedAt` on the state doc, and write one `writeAudit` entry with a system ctx (`{ user: { id:null, name:"Asset Registry sync", role:"system" } }`).
     7. On failure, record `lastStatus:"error"` and `lastError`, and change nothing else.
   - `registrySyncStatus()`: same response shape as WIPlan's, without `history`.
2. **`assetRegistryWebhook.js` (new):** a port of WIPlan's `backend/src/assetRegistryWebhook.js`. Keep `verifyRegistryWebhook` (HMAC-SHA256 over `"<ts>.<body>"`, 5-minute tolerance, `timingSafeEqual`), and `createSyncTrigger` / `registryWebhookHandler` (answer 204 and debounce into one `syncAssets`). Remove the history branch: `addEvent` only sets `assets = true`, and `ping` and `history.imported` do nothing. Without `REGISTRY_WEBHOOK_SECRET` or the sync config, answer 503.
3. **`assetRegistry.js`:**
   - Add `source` and `registry_synced_at` to `LIST_PROJECTION`. A doc without `source` is reported as `"widispatch"`.
   - `updateAsset` and `deleteAsset` throw a 409 ("This asset is managed in the Asset Registry, so it can't be changed in WIDispatch") when the doc is `source:"registry"`.
   - `createAsset` refuses an id that belongs to a registry doc. The existing duplicate-id 409 already covers this.
4. **`server.js`:**
   - Register `POST /api/hooks/registry` with `express.raw({ type: "*/*" })` **before** `app.use(express.json())` and before `requireUser`. Add it to the route manifest as `public`.
   - Add `GET /api/assets/registry-sync` (signed-in) for the status, and `POST /api/assets/registry-sync` (manager) for Pull now. It answers 409 when the sync isn't configured.
   - Start `startAssetRegistrySync()` in the `app.listen` callback. Stop it, and the webhook trigger, on SIGINT/SIGTERM.
5. **`backend/scripts/pull-registry-assets.js`** and the `npm run db:pull-assets` script: run the sync once and print the counts, like WIPlan's.

## Frontend (`frontend/src/`)
Port WIPlan's pieces. Most files are near-identical siblings.
- Copy `lib/useAssetRegistrySync.js`, `lib/registryChanges.js` (drop the history wording from `describePull`), `lib/assetSource.js` (labels "Registry" / "WIDispatch only"), and `components/AssetSourceBadge.jsx` + `.css`. Add `fetchAssetRegistrySync` and `pullAssetRegistry` to `api/assets.js` (or wherever the asset fetchers live; `api/metrics.js` holds createAsset today).
- `pages/AssetRegistryPage.jsx`: the "Pull now" button, a "managed by the Asset Registry · last synced …" subtitle, the "registry changed, reload" banner, and a "WIDispatch only" footer count. Mirror WIPlan's `AssetRegistryPage.jsx` (lines ~179–360).
- `components/AssetListView.jsx` and `AssetMapView.jsx`: a source badge column / field, and a source filter.
- `pages/AssetDetailPage.jsx` and `components/AssetForm.jsx`: show the badge, and hide edit and delete for registry assets.
- Unit tests next to the libs: `assetSource.test.js`, `registryChanges.test.js` (copy WIPlan's).

## Config and docs
- Add to `.env.local` (repo root): `ASSET_REGISTRY_API_URL`, `ASSET_REGISTRY_API_KEY`, `ASSET_REGISTRY_COMPANY`, `REGISTRY_WEBHOOK_SECRET`, and the optional `ASSET_REGISTRY_SYNC_MINUTES`. Document them in CLAUDE.md's Configuration section and in a short `docs/asset-registry.md`.
- Commit this design as `docs/superpowers/specs/2026-12-21-asset-registry-sync-design.md` and the step plan under `docs/superpowers/plans/`, following the repo's conventions.
- Registry side, operator steps only (no registry code change):
  - `npm run client:create -- "WIDispatch Desktop"` with the `assets:read` scope.
  - `npm run webhook:create -w backend -- <client id> https://<widispatch host>/api/hooks/registry --events "asset.*,assets.changed"`.
  - Add the WIDispatch host to `WEBHOOKS_ALLOWED_HOSTS`. For local testing, set `WEBHOOKS_ALLOW_HTTP=1`.

## Verification
- **Unit tests** (`cd backend && npm test`), in `assetRegistrySync.test.js` and `assetRegistryWebhook.test.js`, adapted from WIPlan's:
  - `registryDocToRow` strips the registry-only keys.
  - Paging stops at `total`, and a list that changes mid-read throws.
  - The 0-asset guard throws.
  - A good signature passes, and a bad or stale one is refused.
  - A burst of deliveries runs one sync.
- **DB tests** against a throwaway Mongo database, using `testing/authHelper.js` like `authFlows.test.js` does, with a stubbed `fetch`:
  - The first pull inserts registry docs and keeps WIDispatch-only docs.
  - A second pull updates changed fields and retires a missing asset.
  - An asset that comes back is restored.
  - A tank is matched by its id.
  - A category change moves the doc.
  - Concurrent runs: one returns `skipped`.
  - PUT and DELETE on a registry asset return 409, while a WIDispatch-only asset still edits.
  - The webhook route returns 503 when not configured, 401 for a forged delivery and 204 for a signed one.
  - `routePermissions.test.js` manifest updated.
- `cd frontend && npm test && npm run typecheck`.
- **End to end:**
  - Run the registry locally (`npm run dev:api` on :4100), create a key and a webhook pointing at `http://127.0.0.1:4000/api/hooks/registry`, then run `npm run db:pull-assets` in WIDispatch. `fetched` should equal the registry's `total`.
  - Approve a change in the registry and watch WIDispatch log "asset registry webhook: synced".
  - In the UI, check the badges, Pull now, read-only registry assets, and that the existing networks, Demand and a simulation run still work with the WIDispatch-only assets.
