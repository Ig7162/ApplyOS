/** pnpm dev:token <applicationId> [--control]  -> prints a live-view URL with the token in the #fragment. */
import { db } from "@/db";
import { issueLiveViewToken } from "@/db/live-view-tokens";

async function main() {
  const id = process.argv[2];
  if (!id) throw new Error("usage: pnpm dev:token <applicationId> [--control]");
  const scope = process.argv.includes("--control") ? "CONTROL" : "VIEW";
  const { token, expiresAt } = await issueLiveViewToken(db, id, scope);
  const port = process.env.GATEWAY_PORT ?? "8081";
  console.log(`scope:   ${scope}\nexpires: ${expiresAt.toISOString()}\nws:      ws://localhost:${port}/live/${id}\ntoken:   ${token}\nviewer:  http://localhost:3000/applications/${id}/live  (sign in as the owner; the page issues its own token)`);
  process.exit(0);
}
main();
