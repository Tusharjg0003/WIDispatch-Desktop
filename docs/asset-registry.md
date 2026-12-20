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
- **WIDispatch's own assets** (no `source`) are never changed or removed by the pull, stay
  editable, and show **WIDispatch only**. New assets can still be created here. A registry
  asset with the same id as one of them takes it over.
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
