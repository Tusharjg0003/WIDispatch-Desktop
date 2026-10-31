// Creates the shared auth indexes and the Dispatch demo accounts for one company.
//
//   node src/scripts/seed-users.js --company <id>
//
// The company must already exist. Existing accounts are never modified, so this
// is safe to re-run; real users are created and assigned in the admin portal.
// This writes to the shared widispatch_users database: check MONGODB_URI first.

import bcrypt from "bcryptjs";
import { PORTAL } from "../auth.js";
import { closeDb, getCompanyDb, getUsersDb } from "../db.js";

function companyArg(argv = process.argv) {
  const index = argv.findIndex((arg) => arg === "--company" || arg.startsWith("--company="));
  const arg = argv[index];
  const value = index === -1 ? undefined : arg.includes("=") ? arg.split("=")[1] : argv[index + 1];
  if (!value || value.startsWith("--")) {
    console.error("Missing required argument: --company <id>   (e.g. --company wtco)");
    process.exit(1);
  }
  return value.trim().toLowerCase();
}

const demoAccounts = (systemIds) => [
  { email: "dispatch.gm@widispatch.local", name: "Dispatch GM (demo)", role: "dispatch_gm", scope: { system_ids: [] } },
  { email: "dispatch.manager@widispatch.local", name: "Dispatch Manager (demo)", role: "dispatch_manager", scope: { system_ids: systemIds.slice(0, 2) } },
  { email: "dispatch.manager2@widispatch.local", name: "Dispatch Manager 2 (demo)", role: "dispatch_manager", scope: { system_ids: systemIds.slice(2, 4) } },
  { email: "dispatch.operator@widispatch.local", name: "Dispatch Operator (demo)", role: "dispatch_operator", scope: { system_ids: systemIds.slice(0, 2) } },
];

async function seed() {
  const company = companyArg();
  const usersDb = await getUsersDb();
  const companyDb = await getCompanyDb(company);

  await usersDb.collection("users").createIndex({ email: 1, portal: 1 }, { unique: true });
  await usersDb.collection("users").createIndex({ company: 1, portal: 1 });
  await usersDb.collection("sessions").createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 });
  await usersDb.collection("sessions").createIndex({ user_id: 1 });

  const systems = await companyDb.collection("transmissionSystems").find({}, { projection: { id: 1 } }).sort({ id: 1 }).toArray();
  const systemIds = systems.map((system) => system.id);
  if (!systemIds.length) console.warn("No transmission systems found: scoped demo users will see nothing.");

  const password_hash = await bcrypt.hash("demo", 10);
  const now = new Date().toISOString();
  let created = 0;
  const accounts = demoAccounts(systemIds);
  for (const account of accounts) {
    const result = await usersDb.collection("users").updateOne(
      { email: account.email, portal: PORTAL },
      {
        $setOnInsert: {
          ...account,
          company,
          portal: PORTAL,
          password_hash,
          status: "active",
          created_at: now,
          updated_at: now,
          last_login: null,
          created_by: "seed",
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount) created += 1;
  }
  console.log(`Done: ${created} demo users created, ${accounts.length - created} already existed (password: demo)`);
}

seed()
  .then(() => closeDb())
  .catch(async (err) => {
    console.error("Seeding failed:", err.message);
    await closeDb();
    process.exitCode = 1;
  });
