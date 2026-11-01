# Dispatch authentication and RBAC

How WIDispatch Desktop decides who can see and change what. The rules live in
`backend/src/rbac.js`; the UI re-exports that file (`frontend/src/lib/rbac.js`) to
hide what the API would refuse, but the API is always the authority.

## Authentication

- Users, sessions and companies live in the shared `widispatch_users` database.
  This portal's tag is `dispatch`, and every user and session query filters by it.
- Cookie: `widispatch_dispatch_session`, httpOnly, `sameSite=lax`, `secure` in
  production, 7 days. It holds a random token; `sessions` stores only its SHA-256.
- `requireUser` re-reads the session, user and company on every request, so role,
  scope, status and company changes apply on the next request.
- Users are created and assigned in the admin portal. This repo has no user screens.
- `node src/scripts/seed-users.js --company <id>` creates the shared indexes and the
  demo accounts (password `demo`). It never changes existing accounts, but it writes
  to the shared users database, so check `MONGODB_URI` first.

### Environment

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | Cluster connection. The database named in it is not used for data. |
| `CORS_ORIGINS` | Comma-separated allowed origins. Defaults to `http://localhost:5173` outside production, and to none in production. |
| `NODE_ENV=production` | Turns on the `secure` cookie flag. |

The cookie works when the frontend and API share a site (localhost, or subdomains of
one domain). Separate domains would need `SameSite=None` and CSRF protection.

## Company isolation

`getCompanyDb(user.company)` resolves `db_name` from `companies`. The company comes
only from the session user. `req.ctx = { user, db, assetSystems }` is passed from the
route to every service function. There is no default database: `getDb()` is gone, and
scripts must take `--company`.

Submitter and approver names come from `widispatch_users`, by company and across all
portals, returning only id, name and email (`userLookup.js`).

## Roles

| Role | Value | Rank | Systems | Network/asset edits | Approvals and publishing |
| --- | --- | --- | --- | --- | --- |
| Dispatch General Manager | `dispatch_gm` | 3 | All in their company | Yes | Yes |
| Dispatch Manager | `dispatch_manager` | 2 | Assigned | In scope | In scope |
| Dispatch Operator | `dispatch_operator` | 1 | Assigned | Network Builder and new assets only | No |

A role this portal doesn't know gets rank 0 and no access. On records, a missing or
foreign `submitted_by_role` counts as operator-level.

## Transmission-system scope

Assignments are in `scope.system_ids`. Membership is computed, not stored
(`systemScope.js`, matching the Transmission portal's `lib/system-scope.ts`): a pipe
carries `specifications.transmissionSystemId`, and an asset belongs to every system
with a pipe touching it.

- The GM ignores scope and sees everything in their company.
- Managers and Operators see assigned systems only. An empty scope sees nothing.
- A shared asset is reachable through any of its systems.
- Unconnected assets, pipes without a system and lines without a system are GM-only,
  with one exception: the Network Builder library.
- The library (`GET /api/assets?library=true`) shows every role the assets in its
  systems plus assets on no system yet. Assets only on other systems stay hidden.
- A new asset has no system until it is saved on a network with a pipe. Saving connects
  it to that pipe's system, which puts it in scope for everyone assigned to that system.

Records are filtered in the query, before aggregation, so totals, trends, rankings,
counts and search never include out-of-scope rows. An out-of-scope id or `plant`
filter is `403`; an id that doesn't exist is `404`.

## Network rules

Saved networks define access here and in the Transmission portal, so a save must
never widen anyone's reach.

- `canViewNetwork`: at least one of its systems in scope.
- `canUseWholeNetwork`: every system in scope, no unassigned pipes, no unconnected
  asset nodes. A network with no systems is GM-only.
- `canEditNetwork`: Operator and above, plus `canUseWholeNetwork`.
- `canDeleteNetwork`: Manager and above, plus `canUseWholeNetwork`.
- On a non-GM's create or update, the request body is validated: every pipe must name
  a system in scope, and every asset node must be in scope or on no system yet.
- On update, the stored network must also pass `canEditNetwork`; on delete, `canDeleteNetwork`.
- The saved result must stay editable by the person saving it. A non-GM can't save a
  network with no pipes or with an unconnected asset (`400`), because it would become
  GM-only at once.
- No role, the GM included, can save a blank network or remove every pipe from one (`400`).
- A partial view returns only the user's pipes and the nodes they connect, with
  `partial: true` and `readOnly: true`. `PUT` replaces all nodes and edges, so it is
  refused for anyone who can't see the whole network.
- List counts are computed from the user's view.

## Simulation rules

A run reads and writes across a whole network, so all simulation access requires
`canUseWholeNetwork`.

- The network is checked on config create and update, and on every run. A preview is
  checked against the network it names, which may be unsaved.
- A config with no `networkId` is visible only to its creator and the GM.
- Plans link to their network through `networkId` (new runs), `network.id` (older
  plans) or `configId`. A plan that resolves to no network is GM-only.
- Runs store `submitted_by`, `submitted_by_role` and `submitted_at`.
- Operators may run and save draft decisions. Only Manager and above publish, and only
  at or above the rank of the plan's submitter.
- Publishing also checks every asset the plan writes to, because the network may have
  changed since the run. It records `published_by` and `published_at` on the plan and on
  each written row. Published plans can't be edited.

## Desktop approvals

The record is loaded first, and its asset comes from the database, never the client.
`canApproveDesktopRecord` needs Manager or above, the asset in scope, and rank at or
above the submitter. Decisions store `desktop_approved_by`, `desktop_approved_by_role`
and `desktop_approved_at`.

## Audit logs

Entries are written by the server only, to the company's shared `auditLogs` collection,
with `metadata.portal: "dispatch"` and a `metadata.system_ids` snapshot. Covered: asset,
network, system and line changes, config deletes, plan publishes, desktop approvals and
log clearing. A failed audit write is logged and doesn't fail the request.

- GM: the whole collection, including other portals' entries.
- Manager: Dispatch entries at their rank and below, for systems in scope. An entry
  with no system is GM-only.
- Operator: `403`.
- `DELETE /api/audit-logs` is GM-only, deletes only `metadata.portal: "dispatch"`, and
  records that it ran.

## Enforcement points

| Layer | Where | What it does |
| --- | --- | --- |
| Session | `app.use("/api", requireUser)` in `server.js` | Everything declared after it needs a session, including future routes. |
| Role | `route(method, path, access, ...)` in `server.js` | Each route declares its access level. |
| Scope | Service functions, through `ctx` and `access.js` | Filters queries and checks the specific record. |
| Rules | `rbac.js` | Pure functions, with no role strings compared elsewhere. |
| UI | `frontend/src/lib/rbac.js`, `readOnly`, `permissions.canPublish` | Hides controls only. |

`routePermissions.test.js` compares every route with an expected list, so a new route
fails the suite until its permission is declared.

## Browser data

`contexts/AuthContext.jsx` owns the session. A `401` on any request clears user data and
reloads to the login page. Windows follow each other over a BroadcastChannel, and
torn-off windows close without handing state back. Tabs, window handoffs, Home filters
and recovered canvases are cleared on sign-out and whenever a different user signs in
(`auth/userData.js`). Theme and layout preferences stay.

## Routes

`signed-in` means a session, plus the scope rule shown.

| Method and path | Access | Scope rule |
| --- | --- | --- |
| `GET /api/health` | public | |
| `POST /api/auth/login` | public | |
| `POST /api/auth/logout`, `GET /api/auth/me` | signed-in | |
| `GET /api/audit-logs` | Manager+ | Rank and system, as above |
| `DELETE /api/audit-logs` | GM | Dispatch entries only |
| `GET /api/operations/overview`, `GET /api/search` | signed-in | In scope; GM all |
| `GET /api/production/summary`, `/records`, `/plants`, `/outages/recent` | signed-in | In scope; GM all |
| `GET /api/production/plant/:id/bundle` | signed-in | In scope; GM all |
| `GET /api/demand/summary`, `/records`, `/city-gates`, `/city-gate/:id/bundle` | signed-in | In scope; GM all |
| `GET /api/transmission/summary`, `/pump-stations`, `/pump-station/:id/bundle` | signed-in | In scope; GM all |
| `GET /api/quality`, `/api/economics`, `/api/economics/plant/:id/bundle` | signed-in | In scope; GM all |
| `GET /api/assets`, `/api/assets/:id` | signed-in | In scope; GM all |
| `POST /api/assets` | Any Dispatch role | Operators and Managers add assets through Insert in the Network Builder |
| `DELETE /api/assets/:id` | GM | |
| `PUT /api/assets/:id` | Manager+ | `canEditAsset` |
| `GET /api/transmission-systems`, `/library`, `/:id/network` | signed-in | In scope; GM all |
| `POST /api/transmission-systems` | GM | |
| `GET /api/transmission-lines` | signed-in | In scope; GM all |
| `POST /api/transmission-lines` | Any Dispatch role | `canCreateLine` |
| `DELETE /api/transmission-lines/:id` | Manager+ | `canManageLine` |
| `GET /api/networks`, `/api/networks/:id` | signed-in | Filtered; GM full |
| `POST`, `PUT /api/networks` | Any Dispatch role | `canEditNetwork` and body validation |
| `DELETE /api/networks/:id` | Manager+ | `canDeleteNetwork` |
| `GET`, `POST /api/simulation-configs`; `GET`, `PUT`, `DELETE /:id`; `POST /:id/run` | signed-in | `canUseWholeNetwork`; no network: creator and GM |
| `GET /api/dispatch-plans/:id`, `PUT /:id/decisions` | signed-in | `canUseWholeNetwork` |
| `POST /api/dispatch-plans/:id/publish` | Manager+ | `canPublishPlan` and plan assets in scope |
| `PATCH /api/demand/:recordId/desktop-approval` | Manager+ | `canApproveDesktopRecord` |
| `PATCH /api/production/maintenance/:recordId/desktop-approval` | Manager+ | `canApproveDesktopRecord` |

`/tiles` is public because it serves map tiles only.
