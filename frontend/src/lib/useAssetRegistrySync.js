import { useCallback, useEffect, useState } from "react";
import { fetchAssetRegistrySync } from "../api/metrics.js";
import { registryChangedSince } from "./registryChanges.js";

// Whether this company's assets come from the Asset Registry (GET /api/assets/registry-sync).
// While they do, registry assets (source "registry") can't be edited or deleted here: the
// API answers 409. WIDispatch's own assets stay editable, and new ones can be created.
// One request is shared by every component, refreshed when a component mounts after a minute.
const MAX_AGE_MS = 60_000;
let cached = null; // { at, promise, value }

function load() {
  if (cached && Date.now() - cached.at < MAX_AGE_MS) return cached.promise;
  const entry = { at: Date.now(), value: cached?.value ?? null };
  entry.promise = fetchAssetRegistrySync()
    .then((status) => { entry.value = status; return status; })
    // An older API without the route: assets are WIDispatch's own, as before.
    .catch(() => { entry.value = { enabled: false }; return entry.value; });
  cached = entry;
  return entry.promise;
}

/** { managed, status }: managed is true when the registry supplies this company's assets. */
export function useAssetRegistrySync() {
  const [status, setStatus] = useState(() => cached?.value ?? null);
  useEffect(() => {
    let live = true;
    load().then((s) => { if (live) setStatus(s); });
    return () => { live = false; };
  }, []);
  return { managed: Boolean(status?.enabled), status };
}

/**
 * While `enabled`, checks the sync status every `intervalMs` (and when the tab
 * comes back into view). `changed` turns true once a pull has changed assets
 * after the first check; markSeen(status?) is called when the page reloads them.
 */
export function useRegistryChanges(enabled, { intervalMs = 30_000 } = {}) {
  const [status, setStatus] = useState(null);
  const [seenAt, setSeenAt] = useState(undefined);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const poll = () => {
      if (document.visibilityState === "hidden") return;
      fetchAssetRegistrySync().then((s) => {
        if (!live || !s) return;
        setStatus(s);
        setSeenAt((prev) => (prev === undefined ? s.lastChangedAt ?? null : prev));
        if (cached) cached.value = s;
      }, () => {});
    };
    poll();
    const timer = setInterval(poll, intervalMs);
    document.addEventListener("visibilitychange", poll);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [enabled, intervalMs]);
  const markSeen = useCallback((next) => {
    const s = next ?? status;
    if (next) setStatus(next);
    if (s) setSeenAt(s.lastChangedAt ?? null);
  }, [status]);
  return { status, changed: registryChangedSince(seenAt, status), markSeen };
}
