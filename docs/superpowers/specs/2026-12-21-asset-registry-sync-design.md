# Asset Registry → WIDispatch sync (design)

Decided with the user on 2026-12-21. This mirrors WIPlan's registry sync
(WIPlan_V2 `docs/superpowers/specs/2026-11-24-asset-registry-sync-design.md`), with
MongoDB storage instead of Postgres. The step plan is in
`docs/superpowers/plans/2026-12-21-asset-registry-sync.md`, and the operator guide is in
`docs/asset-registry.md`.

## Intent
The SWIIMS Asset Registry is the master record of every asset. WIPlan already pulls from it.
WIDispatch should do the same, so the plants, pump stations, city gates and tanks the GIS team
approves show up in WIDispatch's registry, Network Builder and dispatch runs, and stay current.

## Approaches
- **Keep both, like WIPlan (chosen).** Registry assets are added alongside WIDispatch's own and
  tagged `source: "registry"`. Nothing existing breaks: WIDispatch's demand records, saved
  networks and dispatch plans name its own ids (`citygate-001`), which the registry doesn't use
  (`swa-gate-027`, `plant-<ExternalID>`).
- Replace WIDispatch's assets with the registry's (an exact mirror). Rejected: the old ids would
  stop matching their demand records, networks and configs.
- Match registry assets onto existing docs by external id. Rejected: more work, and the external
  ids don't line up.

## Decided
- **Assets only.** WIDispatch's daily numbers come from the portals, so the registry's history
  is not copied. `history.imported` deliveries are acknowledged and ignored.
- **Read-only registry assets.** Editing or deleting one answers 409. WIDispatch's own assets
  stay editable, and new ones can still be created.
- **Retire, never delete.** An asset gone from the registry becomes `active: false`,
  `status: "decommissioned"`. If it comes back, it gets the registry's values again.

## Calls made in building it
- Registry assets go into the existing four collections, not a new one, because every reader
  (Demand, the dispatch engine, the Network Builder palette) already uses them.
- `ASSET_REGISTRY_COMPANY` names the one company that receives the assets. WIDispatch keeps
  each company in its own database, and the registry is a single list.
- Writes use `$set` with the registry's keys only. Keys a previous copy had that the registry has
  since dropped are `$unset` (tracked in `registry_keys`), so a field a portal adds to the doc
  survives. A content hash (`registry_hash`) skips docs that haven't changed.
- A tank is matched on `id` or `StorageID`, because CSV-era tanks carry only `StorageID`.
- An asset whose category changed is moved, by deleting the registry's old copy in the other
  collection.
- Two runs never overlap: a lease on the `assetRegistrySync` state doc, which expires after
  10 minutes if a run dies.
- Pull now is for managers (`hasManagerAccess`), like the API's `manager` routes. It answers 502
  when the registry can't be reached, and 409 for a company the sync doesn't feed.

## Follow-up, same day: the registry is the source

The user's direction after the first build:
- **The registry's assets are the real ones.** WIDispatch's Mongo assets were test data.
- **Same structure.** The collections and field names stay as they are; only the source changes.
  City gates are the registry's handover points.
- **Assets are created only in the Network Builder,** as in WIPlan. They are tagged as
  WIDispatch's own, and the Asset Registry page has no New asset any more.
- **New test inputs for the real assets.** The old ones, and the network, configs and plans built
  on the test assets, are deleted. The window is the last 90 days and the next 30.

**My call:** the sync itself still never deletes anything. A one-off, explicit
`db:reset-test-data` does the swap. It only reports unless `--apply` is given, and it pulls first,
removing nothing if the pull fails. The generator (`testData.js`) is pure and seeded, and copies
the shapes of the live portal collections.
