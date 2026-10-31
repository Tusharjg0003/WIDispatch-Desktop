import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { ObjectId } from "mongodb";
import { findActiveCompany, getCompanyDb, getUsersDb } from "./db.js";
import { loadAssetSystems } from "./systemScope.js";
import { getRoleDisplayName } from "./rbac.js";
import { unauthorized } from "./httpErrors.js";

// Session auth on the schema every portal shares. Sessions and users are always
// queried by this portal's tag, so another portal's session is never accepted.
export const PORTAL = "dispatch";
export const SESSION_COOKIE = "widispatch_dispatch_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const sessionCookieOptions = () => ({
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: SESSION_TTL_MS,
});

// Spent on an unknown email so its response takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString("hex"), 10);

// Only the hash is stored, so a leaked sessions collection can't be replayed.
const hashToken = (token) => createHash("sha256").update(token).digest("hex");

export function readSessionToken(req) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const at = part.indexOf("=");
    if (at !== -1 && part.slice(0, at).trim() === SESSION_COOKIE) return part.slice(at + 1).trim();
  }
  return null;
}

function toUser(doc) {
  return {
    id: doc._id.toString(),
    email: doc.email,
    name: doc.name,
    company: doc.company,
    portal: doc.portal,
    role: doc.role,
    roleName: getRoleDisplayName(doc.role),
    scope: { system_ids: Array.isArray(doc.scope?.system_ids) ? doc.scope.system_ids : [] },
    status: doc.status,
    last_login: doc.last_login ?? null,
  };
}

/** The signed-in user, re-read on every call so admin changes apply at once. */
async function getSessionUser(token) {
  if (!token) return null;
  const usersDb = await getUsersDb();
  const session = await usersDb.collection("sessions").findOne({
    _id: hashToken(token),
    portal: PORTAL,
    expires_at: { $gt: new Date() },
  });
  if (!session || !ObjectId.isValid(session.user_id)) return null;

  const user = await usersDb.collection("users").findOne({
    _id: new ObjectId(session.user_id),
    portal: PORTAL,
    status: "active",
  });
  if (!user || !(await findActiveCompany(user.company))) return null;
  return toUser(user);
}

/** Null on bad credentials; which check failed is never revealed. */
export async function login(email, password) {
  if (typeof email !== "string" || typeof password !== "string" || !email || !password) return null;
  const usersDb = await getUsersDb();
  const user = await usersDb.collection("users").findOne({
    email: email.trim().toLowerCase(),
    portal: PORTAL,
    status: "active",
  });
  const matches = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
  if (!user || !matches || !(await findActiveCompany(user.company))) return null;

  const token = randomBytes(32).toString("hex");
  const now = new Date();
  await usersDb.collection("sessions").insertOne({
    _id: hashToken(token),
    user_id: user._id.toString(),
    portal: PORTAL,
    created_at: now,
    expires_at: new Date(now.getTime() + SESSION_TTL_MS),
  });
  await usersDb.collection("users").updateOne({ _id: user._id }, { $set: { last_login: now.toISOString() } });
  return { token, user: toUser(user) };
}

export async function logout(token) {
  if (!token) return;
  const usersDb = await getUsersDb();
  await usersDb.collection("sessions").deleteOne({ _id: hashToken(token), portal: PORTAL });
}

/**
 * Express middleware. The context is what service functions receive; its company
 * comes only from the session user. A database failure surfaces as a 500 rather
 * than a 401, so an outage doesn't look like a sign-out and wipe client data.
 */
export async function requireUser(req, _res, next) {
  try {
    const user = await getSessionUser(readSessionToken(req));
    if (!user) throw unauthorized();
    const db = await getCompanyDb(user.company);
    req.ctx = { user, db, assetSystems: await loadAssetSystems(db) };
    next();
  } catch (err) {
    next(err);
  }
}
