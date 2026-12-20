// Pull assets from the Asset Registry API into one company's asset collections
// (plants, pumps, cityGates, tanks: ASSET_CATEGORIES).
//
// ASSET_REGISTRY_API_URL (the registry's base address), ASSET_REGISTRY_API_KEY
// (a read-only API key) and ASSET_REGISTRY_COMPANY (the company whose database
// receives them) turn the sync on. The registry is one utility-wide list, so it
// goes to one company, never to whichever company a request comes from.
//
// Every asset has an owner (`source`):
// - "registry": written by this sync, every registry field as the registry has
//   it, read-only in WIDispatch. One the registry no longer has is retired
//   (active = false, status = "decommissioned"), never deleted: networks, demand
//   records and dispatch plans may still name it.
// - anything else (no `source`): made in WIDispatch or a portal. The sync never
//   changes or removes these, except that a registry asset with the same id takes
//   the doc over (it becomes "registry").
// Registry assets go into the same collections as WIDispatch's own, because the
// Demand tab, the dispatch engine and the Network Builder palette read those.
//
// Only the registry's own keys are written ($set), and keys a previous copy had
// that the registry has since dropped are removed (`registry_keys`), so a field a
// portal adds to the doc survives. Nothing changes if the registry can't be read,
// returns no assets, or its list changes while it is being paged.
//
// The API process runs it on a timer (startAssetRegistrySync); `npm run
// db:pull-assets` runs it once.
import { createHash, randomUUID } from "node:crypto";
import { getCompanyDb } from "./db.js";
import { ASSET_CATEGORIES } from "./assetRegistry.js";
import { normalizeAllowedAsset } from "./assetTypes.js";
import { writeAudit } from "./auditLog.js";

// Keys the registry adds to an asset that are its own bookkeeping, not asset data
// (its created_by/updated_by are registry users, not WIDispatch's), plus the keys
// this sync owns on the stored doc.
const REGISTRY_ONLY_KEYS = new Set([
  "taxonomy_node_id", "taxonomy", "version", "created_by", "updated_by",
  "deleted_at", "deleted_by", "historyFrom", "historyTo", "pendingChanges",
  "_id", "category", "source", "registry_synced_at", "registry_hash", "registry_keys",
]);
const PAGE_SIZE = 5000; // the registry's largest list page
const REQUEST_TIMEOUT_MS = 30_000;
const LEASE_MS = 10 * 60_000; // longer than any run; a crashed run's lease simply expires
const STATE = "assetRegistrySync";
const STATE_ID = "state";
const SYSTEM_USER = { id: null, name: "Asset Registry sync", role: "system" };
const DEFAULT_INTERVAL_MINUTES = 60;

/** The registry's base address, key and target company from the environment, or null when any is unset. */
export function registryConfig(env = process.env) {
  // A user:password@ in the address is dropped: the key is the only credential, and
  // fetch refuses such an address with an error that repeats it, password included.
  const url = stripCredentials(String(env.ASSET_REGISTRY_API_URL ?? "").trim()).replace(/\/+$/, "").replace(/\/api(\/v1)?$/, "");
  const key = String(env.ASSET_REGISTRY_API_KEY ?? "").trim();
  const company = String(env.ASSET_REGISTRY_COMPANY ?? "").trim();
  return url && key && company ? { url, key, company } : null;
}

export const isRegistrySyncEnabled = () => Boolean(registryConfig());

// Any scheme://user:pass@ (or user@) in a text, with the credentials taken out.
const CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi;
const scrub = (text) => String(text).replace(CREDENTIALS, "$1");

function stripCredentials(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    if (!u.username && !u.password) return url;
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    return scrub(url);
  }
}

/** The address for messages: never a user:password@ someone put in the URL. */
export function displayUrl(url) {
  try {
    return stripCredentials(new URL(url).toString()).replace(/\/+$/, "");
  } catch {
    return "the configured address";
  }
}

async function getPage({ url, key }, offset, fetchImpl) {
  const address = `${url}/api/v1/assets?limit=${PAGE_SIZE}&offset=${offset}`;
  let res;
  try {
    res = await fetchImpl(address, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`Could not reach the Asset Registry at ${displayUrl(url)}: ${scrub(err.cause?.message ?? err.message)}`);
  }
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* reported below */ }
  if (!res.ok) {
    const detail = body?.error?.message ?? body?.error ?? body?.message ?? text.slice(0, 200);
    throw new Error(`The Asset Registry answered ${res.status}${detail ? `: ${scrub(detail)}` : ""}`);
  }
  if (!Array.isArray(body?.assets) || !Number.isFinite(body?.total)) {
    throw new Error("The Asset Registry's asset list was not in the expected shape ({ assets, total })");
  }
  return body;
}

/** Every live asset in the registry, paged. Throws if the list changes while it is read. */
export async function fetchRegistryAssets(config = registryConfig(), { fetchImpl = fetch } = {}) {
  if (!config) throw new Error("ASSET_REGISTRY_API_URL, ASSET_REGISTRY_API_KEY and ASSET_REGISTRY_COMPANY must all be set");
  const byId = new Map();
  let offset = 0;
  let total = 0;
  for (;;) {
    const page = await getPage(config, offset, fetchImpl);
    total = page.total;
    for (const asset of page.assets) byId.set(String(asset.id), asset);
    offset += page.assets.length;
    if (!page.assets.length || offset >= total) break;
  }
  // Offset paging over a list that changed in between can skip an asset, which
  // would then be retired here by mistake: refuse and let the next run retry.
  if (byId.size !== total) {
    throw new Error(`The Asset Registry's list changed while it was read (${byId.size} of ${total} assets); try again`);
  }
  return [...byId.values()];
}

// Key order must not make an unchanged asset look changed.
const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])]));
  }
  return value;
};
const fingerprint = (fields) => createHash("sha256").update(JSON.stringify(stable(fields))).digest("hex");

/**
 * A registry asset → { category, fields } to store, or { skip } with the reason
 * it can't be. `fields` is what the doc gets from the registry, without `category`
 * (the collection says it) and without the registry's bookkeeping.
 */
export function registryDocToRow(doc) {
  const id = doc?.id == null ? "" : String(doc.id).trim();
  if (!id) return { skip: "no id" };
  if (!ASSET_CATEGORIES[doc.category]) return { skip: `unknown category "${doc.category}"` };
  const asset = normalizeAllowedAsset(doc);
  if (!asset) return { skip: `asset type "${doc.asset_type}" is not one WIDispatch supports for a ${doc.category}` };
  const fields = { id };
  for (const [key, value] of Object.entries(asset)) {
    if (!REGISTRY_ONLY_KEYS.has(key) && key !== "id" && value !== undefined) fields[key] = value;
  }
  return { category: doc.category, fields };
}

// Tanks imported from CSV carry only StorageID; a registry tank with that id is the same tank.
const idMatch = (category, id) => (category === "tank" ? { $or: [{ id }, { StorageID: id }] } : { id });
const docIds = (doc) => [doc.id, doc.StorageID].filter((v) => v != null && v !== "").map(String);

/** Why the database refused one asset's write, in words. */
function writeRefusal(writeError, collectionName) {
  const code = writeError.code ?? writeError.err?.code;
  const message = String(writeError.errmsg ?? writeError.err?.errmsg ?? writeError.message ?? "");
  if (code === 11000) {
    const key = message.match(/dup key: (\{.*\})/)?.[1] ?? "a unique field";
    return `another asset in ${collectionName} already has ${key} (a unique index in the company's database)`;
  }
  return `the database refused it: ${message.slice(0, 200)}`;
}

async function takeLease(db, lockId, now) {
  try {
    await db.collection(STATE).updateOne(
      { _id: STATE_ID, $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: null }, { lockedUntil: { $lt: now } }] },
      { $set: { lockedUntil: new Date(now.getTime() + LEASE_MS), lockId } },
      { upsert: true }
    );
    return true;
  } catch (err) {
    // The upsert tried to insert a second "state" doc: another run holds the lease.
    if (err?.code === 11000) return false;
    throw err;
  }
}

const releaseLease = (db, lockId) =>
  db.collection(STATE).updateOne({ _id: STATE_ID, lockId }, { $unset: { lockedUntil: "", lockId: "" } });

/**
 * Pull the registry's assets and store them. Resolves to the run's counts, or
 * { skipped } when the sync isn't configured or another run holds the lease.
 * `db` overrides the company database (tests).
 */
export async function syncAssets({ fetchImpl = fetch, config = registryConfig(), db: givenDb } = {}) {
  if (!config) return { skipped: "not configured" };
  const db = givenDb ?? await getCompanyDb(config.company);
  const lockId = randomUUID();
  if (!await takeLease(db, lockId, new Date())) return { skipped: "already running" };
  const state = db.collection(STATE);
  try {
    const docs = await fetchRegistryAssets(config, { fetchImpl });
    if (!docs.length) throw new Error("The Asset Registry returned no assets; nothing was changed");

    const byCategory = Object.fromEntries(Object.keys(ASSET_CATEGORIES).map((c) => [c, []]));
    const skipped = [];
    for (const doc of docs) {
      const { category, fields, skip } = registryDocToRow(doc);
      if (skip) skipped.push({ id: String(doc?.id ?? ""), reason: skip });
      else byCategory[category].push(fields);
    }
    // Every id the registry has, stored or not: an asset WIDispatch can't store is
    // left as it is rather than retired.
    const registryIds = docs.map((d) => String(d.id));

    const first = !(await state.findOne({ _id: STATE_ID }))?.firstPullAt;
    const now = new Date();
    const counts = { inserted: 0, claimed: 0, updated: 0, unchanged: 0, moved: 0, retired: 0 };

    for (const [category, collectionName] of Object.entries(ASSET_CATEGORIES)) {
      const collection = db.collection(collectionName);
      const rows = byCategory[category];
      const ids = rows.map((r) => r.id);
      const existing = new Map();
      for (const doc of await collection.find(
        category === "tank" ? { $or: [{ id: { $in: ids } }, { StorageID: { $in: ids } }] } : { id: { $in: ids } },
        { projection: { _id: 0, id: 1, StorageID: 1, source: 1, registry_hash: 1, registry_keys: 1 } }
      ).toArray()) {
        for (const id of docIds(doc)) existing.set(id, doc);
      }

      const ops = [];
      const opKinds = []; // per op: which count it went into, and its asset id
      for (const fields of rows) {
        const hash = fingerprint(fields);
        const old = existing.get(fields.id);
        const set = { ...fields, source: "registry", registry_hash: hash, registry_keys: Object.keys(fields), registry_synced_at: now };
        if (!old) {
          counts.inserted += 1;
          ops.push({ insertOne: { document: set } });
          opKinds.push({ kind: "inserted", id: fields.id });
          continue;
        }
        if (old.source === "registry" && old.registry_hash === hash) {
          counts.unchanged += 1;
          continue;
        }
        const kind = old.source === "registry" ? "updated" : "claimed";
        counts[kind] += 1;
        opKinds.push({ kind, id: fields.id });
        const dropped = (old.registry_keys ?? []).filter((k) => !(k in fields));
        ops.push({
          updateOne: {
            filter: idMatch(category, fields.id),
            update: { $set: set, ...(dropped.length ? { $unset: Object.fromEntries(dropped.map((k) => [k, ""])) } : {}) },
          },
        });
      }
      // Unordered, so one asset the company's indexes refuse (a company database can
      // have unique indexes besides `id`, e.g. cityGates.external_id) is reported as
      // not stored and the rest are still written.
      const failed = new Set();
      if (ops.length) {
        try {
          await collection.bulkWrite(ops, { ordered: false });
        } catch (err) {
          const writeErrors = [].concat(err?.writeErrors ?? []);
          if (!writeErrors.length) throw err;
          for (const we of writeErrors) {
            const op = opKinds[we.index];
            if (!op) continue;
            counts[op.kind] -= 1;
            failed.add(op.id);
            skipped.push({ id: op.id, reason: writeRefusal(we, collectionName) });
          }
        }
      }

      // A registry asset whose category changed: its old copy goes, once the new
      // one is stored. Only the registry's own docs; one WIDispatch made under that
      // id is never touched.
      const stored = ids.filter((id) => !failed.has(id));
      const elsewhere = Object.entries(ASSET_CATEGORIES).filter(([c]) => c !== category).map(([, name]) => name);
      for (const other of elsewhere) {
        if (!stored.length) break;
        counts.moved += (await db.collection(other).deleteMany({ source: "registry", id: { $in: stored } })).deletedCount;
      }

      // Only the registry's own docs: WIDispatch's assets are never retired by it.
      // The hash goes too, so an asset that comes back is written again in full,
      // and active/status join its registry keys, so that write clears them when
      // the registry's copy doesn't carry them.
      counts.retired += (await collection.updateMany(
        { source: "registry", id: { $nin: registryIds }, $or: [{ active: { $ne: false } }, { status: { $ne: "decommissioned" } }] },
        {
          $set: { active: false, status: "decommissioned", registry_synced_at: now },
          $unset: { registry_hash: "" },
          $addToSet: { registry_keys: { $each: ["active", "status"] } },
        }
      )).modifiedCount;
    }

    let local = 0;
    for (const name of Object.values(ASSET_CATEGORIES)) {
      local += await db.collection(name).countDocuments({ source: { $ne: "registry" } });
    }

    const result = { firstPull: first, fetched: docs.length, ...counts, notStored: skipped.length, local };
    const changed = Boolean(counts.inserted || counts.claimed || counts.updated || counts.moved || counts.retired);
    await state.updateOne({ _id: STATE_ID }, {
      $set: {
        lastRunAt: now, lastOkAt: now, lastStatus: "ok", lastError: null,
        lastCounts: { ...result, skippedAssets: skipped.slice(0, 50) },
        ...(changed ? { lastChangedAt: now } : {}),
      },
      $min: { firstPullAt: now },
    });
    await writeAudit({ db, user: SYSTEM_USER }, {
      action: "asset_registry_sync", targetType: "asset", targetName: "Asset Registry",
      details: { ...result, skippedAssets: skipped.slice(0, 50) },
    });
    return { ...result, skippedAssets: skipped };
  } catch (err) {
    await state.updateOne({ _id: STATE_ID }, { $set: { lastRunAt: new Date(), lastStatus: "error", lastError: err.message } }).catch(() => {});
    throw err;
  } finally {
    await releaseLease(db, lockId).catch(() => {});
  }
}

/** Whether `company`'s assets come from the registry. */
export const syncsCompany = (company, config = registryConfig()) => Boolean(config && company && config.company === String(company));

/**
 * What the UI shows for a signed-in user's company (`db` is its database):
 * whether its assets come from the registry, and the last run. Another
 * company's users see { enabled: false }: its assets are all its own.
 * `detailed` (managers): the last error as it happened and the assets that
 * couldn't be stored. Everyone else gets only that the last pull failed, since
 * the error can name internal hosts and the registry's own messages.
 */
export async function registrySyncStatus({ db, company, detailed = false }) {
  if (!syncsCompany(company)) return { enabled: false };
  const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
  const s = await db.collection(STATE).findOne({ _id: STATE_ID });
  let lastCounts = s?.lastCounts ?? null;
  if (lastCounts && !detailed) {
    const { skippedAssets: _skipped, ...counts } = lastCounts;
    lastCounts = counts;
  }
  return {
    enabled: true,
    firstPullAt: iso(s?.firstPullAt),
    lastRunAt: iso(s?.lastRunAt),
    lastOkAt: iso(s?.lastOkAt),
    lastChangedAt: iso(s?.lastChangedAt),
    lastStatus: s?.lastStatus ?? null,
    lastError: s?.lastError ? (detailed ? s.lastError : "The last pull from the Asset Registry failed; a manager can see why.") : null,
    lastCounts,
  };
}

const describe = (r) => r.skipped
  ? `skipped (${r.skipped})`
  : `${r.fetched} fetched, ${r.inserted} new, ${r.updated} updated, ${r.claimed} taken over from WIDispatch, ${r.moved} moved category, ${r.retired} retired, ${r.notStored} not stored; ${r.local} WIDispatch-only assets kept${r.firstPull ? " (first pull)" : ""}`;

/**
 * Run the sync shortly after start, then every ASSET_REGISTRY_SYNC_MINUTES
 * (default 60). Does nothing when the registry isn't configured. Runs never
 * overlap: the next is scheduled when one finishes. Returns { stop }.
 */
export function startAssetRegistrySync({ firstDelayMs = 10_000, log = console } = {}) {
  if (!isRegistrySyncEnabled()) return { stop: async () => {} };
  const minutes = Number(process.env.ASSET_REGISTRY_SYNC_MINUTES);
  const intervalMs = (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_INTERVAL_MINUTES) * 60_000;
  let timer = null;
  let running = null;
  let stopped = false;
  const schedule = (ms) => {
    if (stopped) return;
    timer = setTimeout(run, ms);
    timer.unref();
  };
  const run = () => {
    running = syncAssets()
      .then((r) => log.log(`asset registry sync: ${describe(r)}`))
      .catch((err) => log.error(`asset registry sync failed: ${err.message}`))
      .finally(() => { running = null; schedule(intervalMs); });
  };
  schedule(firstDelayMs);
  log.log(`asset registry sync: every ${intervalMs / 60_000} min, into company "${registryConfig().company}"`);
  return {
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}

export { describe as describeSyncResult };
