import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { MongoClient } from "mongodb";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Env lives in the repo root (.env.local), one level above backend/.
dotenv.config({ path: path.resolve(__dirname, "../../.env.local") });

const uri = process.env.MONGODB_URI;
if (!uri) {
  throw new Error("MONGODB_URI is not set (expected in repo-root .env.local)");
}

// Users, sessions and companies are shared by every WIDispatch portal. Each
// company's operational data lives in its own database, named by `db_name` on
// its company record. The database in MONGODB_URI is never used for data.
const USERS_DB = "widispatch_users";

const client = new MongoClient(uri);
let clientPromise = null;

function getClient() {
  if (!clientPromise) clientPromise = client.connect();
  return clientPromise;
}

export async function getUsersDb() {
  return (await getClient()).db(USERS_DB);
}

/** The active company record, or null when it is unknown or disabled. */
export async function findActiveCompany(companyId) {
  if (!companyId) return null;
  const db = await getUsersDb();
  return db.collection("companies").findOne({ _id: companyId, status: "active" });
}

/**
 * Data database for a company. Callers must take the id from the session user
 * or an explicit script argument, never from a request.
 */
export async function getCompanyDb(companyId) {
  const company = await findActiveCompany(companyId);
  if (!company) throw new Error(`Company "${companyId}" is unknown or disabled`);
  return (await getClient()).db(company.db_name);
}

export async function closeDb() {
  await client.close();
  clientPromise = null;
}
