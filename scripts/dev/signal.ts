/** pnpm dev:signal <applicationId> resume|cancel */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { applications } from "@/db/schema";
import { createRedis } from "@/lib/redis";
import { sendRunSignal } from "@/queue/enqueue";

async function main() {
  const [id, kind] = [process.argv[2], process.argv[3]?.toUpperCase()];
  if (!id || (kind !== "RESUME" && kind !== "CANCEL")) throw new Error("usage: pnpm dev:signal <applicationId> resume|cancel");
  const [app] = await db.select({ attempt: applications.attemptCount }).from(applications).where(eq(applications.id, id));
  if (!app) throw new Error("no such application");
  const redis = createRedis(process.env.REDIS_URL!);
  await sendRunSignal(redis, id, { kind, attempt: app.attempt, actor: "SYSTEM", at: new Date().toISOString() });
  console.log(`sent ${kind} for ${id}`);
  process.exit(0);
}
main();
