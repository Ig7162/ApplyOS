/** pnpm dev:snapshot-fixture <id>  -> prints a failure snapshot as fake-DOM fixture HTML for a test. */
import { db } from "@/db";
import { getFailureSnapshot } from "@/db/failure-snapshots";
import { snapshotToHtml } from "@/domain/failure-snapshot";

async function main() {
  const id = process.argv[2];
  if (!id) throw new Error("usage: pnpm dev:snapshot-fixture <id>");
  const row = await getFailureSnapshot(db, id);
  if (!row) throw new Error("no snapshot with that id (they are deleted after 30 days)");
  const comment = `${row.ats} ${row.host} | ${row.outcome} | ${row.kind} | ${row.label}`.replace(/-->|--/g, " ");
  console.log(`<!-- ${comment} -->\n${snapshotToHtml(row.structure)}`);
  process.exit(0);
}
main();
