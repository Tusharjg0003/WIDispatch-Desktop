import { ObjectId } from "mongodb";
import { getUsersDb } from "./db.js";

const REFERENCE_FIELDS = ["submitted_by", "approved_by", "created_by"];

/**
 * Submitters and approvers belong to any portal, so look across all of them, but
 * only inside the user's company, and return only id, name and email.
 */
export async function lookupPublicUsers(ctx, refs) {
  const unique = [...new Set(refs.filter(Boolean).map(String))];
  if (!unique.length) return [];
  const objectIds = unique.filter((ref) => ObjectId.isValid(ref)).map((ref) => new ObjectId(ref));
  const db = await getUsersDb();
  const rows = await db
    .collection("users")
    .find(
      { company: ctx.user.company, $or: [{ _id: { $in: objectIds } }, { id: { $in: unique } }] },
      { projection: { _id: 1, id: 1, name: 1, email: 1 } },
    )
    .toArray();
  return rows.map((user) => ({ id: user.id || String(user._id), name: user.name, email: user.email }));
}

export function publicUsersForRecords(ctx, records) {
  return lookupPublicUsers(ctx, records.flatMap((record) => REFERENCE_FIELDS.map((field) => record[field])));
}

/** id → display name, for rows that show a person's name. */
export async function userNameMap(ctx, refs) {
  const users = await lookupPublicUsers(ctx, refs);
  return new Map(users.map((user) => [user.id, user.name || user.email || user.id]));
}
