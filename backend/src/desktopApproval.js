import { ObjectId } from "mongodb";
import { canApproveDesktopRecord } from "./rbac.js";
import { systemsOfAsset } from "./access.js";
import { writeAudit } from "./auditLog.js";
import { badRequest, forbidden, notFound } from "./httpErrors.js";

/**
 * Approve or reject a record. The asset comes from the stored record, never from
 * the client. Records submitted in other portals carry those portals' roles,
 * which rbac.js treats as operator-level.
 */
export async function decideDesktopApproval(ctx, { collection, recordId, status, label }) {
  if (!["approved", "rejected"].includes(status)) {
    throw badRequest("Desktop approval status must be approved or rejected");
  }

  const records = ctx.db.collection(collection);
  const filter = ObjectId.isValid(recordId)
    ? { $or: [{ id: recordId }, { _id: new ObjectId(recordId) }] }
    : { id: recordId };
  const record = await records.findOne(filter);
  if (!record) throw notFound(`${label} not found`);

  const systemIds = systemsOfAsset(ctx, record.plant_id);
  if (!canApproveDesktopRecord(ctx.user, record, systemIds)) {
    throw forbidden("You cannot decide this record");
  }

  const now = new Date().toISOString();
  const updated = await records.findOneAndUpdate(
    { _id: record._id },
    {
      $set: {
        desktop_approval_status: status,
        desktop_approved_by: ctx.user.id,
        desktop_approved_by_role: ctx.user.role,
        desktop_approved_at: now,
        updated_at: now,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) throw notFound(`${label} not found`);

  await writeAudit(ctx, {
    action: `desktop_${status}`,
    targetType: collection,
    targetId: record.plant_id,
    field: "desktop_approval_status",
    oldValue: record.desktop_approval_status,
    newValue: status,
    systemIds,
    details: { record_id: String(record.id ?? record._id) },
  });
  return updated;
}
