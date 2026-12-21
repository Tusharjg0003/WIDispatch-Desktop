// Start a company over on the Asset Registry's assets, with fresh test inputs.
// See resetTestData.js for exactly what it removes and generates.
//
//   npm run db:reset-test-data -- --company wtco            # report only
//   npm run db:reset-test-data -- --company wtco --apply    # do it
//
// For a company whose data is test data: --apply removes its non-registry assets,
// its portal inputs, networks, simulation configs and dispatch plans. Check
// MONGODB_URI and the report first.
import { closeDb, getCompanyDb, getUsersDb } from "../db.js";
import { resetTestData } from "../resetTestData.js";

function companyArg(argv = process.argv) {
  const index = argv.findIndex((arg) => arg === "--company" || arg.startsWith("--company="));
  const arg = argv[index];
  const value = index === -1 ? undefined : arg.includes("=") ? arg.split("=")[1] : argv[index + 1];
  if (!value || value.startsWith("--")) {
    console.error("Missing required argument: --company <id>   (e.g. --company wtco)");
    process.exit(1);
  }
  return value;
}

const company = companyArg();
const apply = process.argv.includes("--apply");
const table = (counts) => Object.entries(counts).filter(([, n]) => n).map(([c, n]) => `    ${c.padEnd(20)} ${n.toLocaleString("en-US")}`).join("\n") || "    (none)";

try {
  const db = await getCompanyDb(company);
  const r = await resetTestData({ db, usersDb: await getUsersDb(), company, apply });
  console.log(`Company "${company}" (database ${db.databaseName})${apply ? "" : " — REPORT ONLY, nothing changed"}`);
  if (r.pull) console.log(`\n  Pulled from the Asset Registry: ${r.pull.fetched} fetched, ${r.pull.inserted} new, ${r.pull.updated} updated, ${r.pull.notStored} not stored`);
  console.log(`\n  Registry assets${apply ? "" : " (to be pulled)"}:\n${table(r.registryAssets)}`);
  console.log(`\n  ${apply ? "Removed" : "To remove"} (test assets, inputs, networks, configs, plans):\n${table(r.remove)}`);
  console.log(`\n  ${apply ? "Generated" : "To generate"} (test inputs for the registry assets):\n${table(r.generate)}`);
  if (!apply) console.log("\nRun again with --apply to do it.");
} catch (err) {
  console.error(`Reset failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
