# Assets from the Asset Registry

WIDispatch can take its plants, pump stations, city gates and tanks from the SWIIMS Asset
Registry, the same way WIPlan does. It reads them with a read-only API key and stores them in
one company's `plants`, `pumps`, `cityGates` and `tanks` collections, where the Demand tab, the
dispatch engine and the Network Builder already look.

- **When:** about 10 s after the API starts, then every hour, whenever the registry's webhook
  says an asset changed, and on **Pull now** (managers, on the Asset Registry page).
- **Registry assets** carry `source: "registry"` and a **Registry** badge. They are read-only
  here: editing or deleting one answers 409; change it in the registry instead. One the
  registry retires or deletes is retired here (`active: false`, `status: "decommissioned"`),
  never deleted, because networks, demand records and dispatch plans may still name it.
- **WIDispatch's own assets** are made only in the Network Builder, as in WIPlan: the Asset
  Registry page has no New asset any more. They have no `source`, show **WIDispatch only**, stay
  editable, and are never changed or removed by the pull. A registry asset with the same id as
  one of them takes it over.
- City gates are the registry's handover points (`handover_point`, "City gate"), stored in
  `cityGates` as before. The collections and their fields are unchanged; only where the assets
  come from is.
- Only the registry's fields are written, so a field a portal adds to an asset doc survives.
  The registry's bookkeeping (taxonomy, version, its users) is not stored.
- History is not copied: WIDispatch's daily numbers come from the portals.
- **Companies.** Each company has its own database (`wd_<id>`, made by the admin portal). The
  registry feeds the one named by `ASSET_REGISTRY_COMPANY`; every other company's assets stay
  its own, and its users see no registry controls. If that company is disabled in the admin
  portal, the pull logs that and changes nothing.
- **Unique indexes.** A company database can have unique indexes besides `id` (`wd_wtco` has one
  on `cityGates.external_id`, which allows only one gate without an external id). A registry
  asset such an index refuses is counted as not stored; `npm run db:pull-assets` and the sync
  status (managers) list it with the clashing value. The rest of the pull is still written, and
  it is tried again next run.

Code: `backend/src/assetRegistrySync.js` (the pull), `backend/src/assetRegistryWebhook.js`
(the webhook), `frontend/src/lib/useAssetRegistrySync.js` (the UI).

## Configuration

In the repo-root `.env.local`:

| Variable | |
|---|---|
| `ASSET_REGISTRY_API_URL` | The registry's address, e.g. `https://registry.example.org` (with or without `/api/v1`). |
| `ASSET_REGISTRY_API_KEY` | A read-only key with the `assets:read` scope. |
| `ASSET_REGISTRY_COMPANY` | The company (its `_id` in `widispatch_users.companies`, e.g. `wtco`) whose database receives the assets. The registry is one list, so it feeds one company; other companies' assets stay their own. |
| `REGISTRY_WEBHOOK_SECRET` | The `whsec_…` secret printed when the webhook was made. Without it the webhook answers 503 and only the timer and Pull now pull. |
| `ASSET_REGISTRY_SYNC_MINUTES` | Optional; the timer's interval (default 60). |

The first three turn the pull on; without all of them WIDispatch keeps its assets to itself, as
before.

## Setting it up in the registry

A General Manager does this on the registry's **Integrations** page, or from its repository:

```bash
npm run client:create -- "WIDispatch Desktop"            # prints the key once; give it assets:read
npm run webhook:create -w backend -- <client id> https://<widispatch host>/api/hooks/registry --events "asset.*,assets.changed"
```

The registry only sends webhooks to `https://` addresses outside its own network. For an
internal WIDispatch host, add it to the registry's `WEBHOOKS_ALLOWED_HOSTS`; for local testing,
`WEBHOOKS_ALLOW_HTTP=1` allows `http://` and 127.0.0.1.

## Running a pull by hand

```bash
cd backend && npm run db:pull-assets
```

prints what changed (`4 fetched, 4 new, 0 updated, …`) and any asset it couldn't store, with why.
The last run's result is also at `GET /api/assets/registry-sync`.

## Starting a company over on the registry's assets

For a company whose data is test data (as `wtco` was), one command swaps the test assets for the
registry's real ones and gives them fresh test inputs:

```bash
cd backend
npm run db:reset-test-data -- --company wtco            # report only: nothing changes
npm run db:reset-test-data -- --company wtco --apply
```

The company must be the one `ASSET_REGISTRY_COMPANY` names. With `--apply` it:

1. pulls from the registry, and stops (removing nothing) if that fails;
2. removes every asset the registry didn't supply, including ones made in the Network Builder;
3. empties the portal inputs (production, demand, quality, maintenance, outages, issues,
   received and delivered, energy, financial entries, contracted capacity, bundles, external
   events) and the networks, simulation configs and dispatch plans, which name the old assets;
4. generates test inputs for the registry's assets in service, for the last 90 days and the
   next 30: daily production and demand, plant energy, weekly quality and received records,
   delivered records and pump energy for the last 30 days, maintenance, some outages and issues,
   cost entries and one bundle per region. History is mostly approved; the latest days and the
   plans ahead leave some submitted and draft records for the approval queues. The submitters
   are the company's own users (its production, demand, transmission and economic GMs, or the
   next role down).

Every generated document has `data_source: "synthetic-test"` and an id starting `test-`. Audit
and activity logs, users, transmission systems and lines, pipelines and valves are kept. After
the reset, build a network on the registry's assets in the Network Builder; scoped managers and
operators see assets again once a network puts them in their transmission systems.
