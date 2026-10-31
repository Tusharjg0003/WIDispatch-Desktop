import { canManageSystems, canViewAuditLogs, getViewableAuditLogRoles } from "./rbac.js";
import { PORTAL } from "./auth.js";

// `auditLogs` is shared with the other portals in a company's database, so every
// entry here is tagged with this portal. Entries are written only by the service
// functions; the user and role always come from the session. `system_ids` is a
// snapshot, so a later network change doesn't alter who can read an old entry.
const COLLECTION = "auditLogs";

const rid = () => `log-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

/**
 * A failed audit write is logged but doesn't fail the request: the change has
 * already been made, and reporting an error would invite a retry.
 */
export async function writeAudit(ctx, { action, targetType, targetId, targetName, systemIds = [], field, oldValue, newValue, details }) {
  const entry = {
    id: rid(),
    timestamp: new Date().toISOString(),
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action,
    plant_id: targetId ?? null,
    plant_name: targetName ?? null,
    field_changed: field ?? null,
    old_value: oldValue ?? null,
    new_value: newValue ?? null,
    metadata: {
      portal: PORTAL,
      user_role: ctx.user.role,
      target_type: targetType,
      system_ids: [...new Set(systemIds)],
      ...(details ? { details } : {}),
    },
  };
  try {
    await ctx.db.collection(COLLECTION).insertOne(entry);
  } catch (err) {
    console.error(`audit log write failed (${action} ${targetId}):`, err);
  }
}

/**
 * The GM reads the whole collection. A Manager reads this portal's entries from
 * their rank and below, for systems in their scope; an entry with no system is
 * GM-only.
 */
export async function listAuditLogs(ctx, { limit }) {
  if (!canViewAuditLogs(ctx.user)) return { logs: [], total: 0 };
  const query = canManageSystems(ctx.user)
    ? {}
    : {
        "metadata.portal": PORTAL,
        "metadata.user_role": { $in: getViewableAuditLogRoles(ctx.user) },
        "metadata.system_ids": { $in: ctx.user.scope.system_ids },
      };
  const [logs, total] = await Promise.all([
    ctx.db.collection(COLLECTION).find(query, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(limit).toArray(),
    ctx.db.collection(COLLECTION).countDocuments(query),
  ]);
  return { logs, total };
}

/** Removes only this portal's entries, and records that it happened. */
export async function clearAuditLogs(ctx) {
  const { deletedCount } = await ctx.db.collection(COLLECTION).deleteMany({ "metadata.portal": PORTAL });
  await writeAudit(ctx, { action: "audit_logs_cleared", targetType: "audit_log", newValue: deletedCount });
  return { deleted: deletedCount };
}
