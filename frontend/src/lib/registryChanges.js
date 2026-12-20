// Whether the Asset Registry pull changed WIDispatch's assets since a page loaded
// them, and a pull's result in words (GET/POST /api/assets/registry-sync).

/**
 * True when `status.lastChangedAt` is later than `seenAt`, the value when the
 * page loaded its assets. `seenAt` undefined: not known yet (never "changed");
 * null: no pull had changed anything then.
 */
export function registryChangedSince(seenAt, status) {
  const changed = status?.lastChangedAt;
  if (seenAt === undefined || !changed) return false;
  return seenAt === null || new Date(changed) > new Date(seenAt);
}

/** A pull's result in words. An asset taken over from WIDispatch counts as updated. */
export function describePull({ inserted = 0, updated = 0, claimed = 0, retired = 0 } = {}) {
  const parts = [[inserted, "new"], [updated + claimed, "updated"], [retired, "retired"]]
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${n} ${what}`);
  return parts.length ? `Pulled from the Asset Registry: ${parts.join(", ")}.` : "Already up to date with the Asset Registry.";
}
