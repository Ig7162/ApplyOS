/** pnpm dev:enqueue <applicationId> */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { applications } from "@/db/schema";
import { createRedis } from "@/lib/redis";
import { createRunQueue, enqueueApplicationRun } from "@/queue/enqueue";

async function main() {
  const id = process.argv[2];
  if (!id) throw new Error("usage: pnpm dev:enqueue <applicationId>");
  const [app] = await db.select({ attempt: applications.attemptCount, status: applications.status }).from(applications).where(eq(applications.id, id));
  if (!app) throw new Error("no such application");
  if (app.status !== "QUEUED") throw new Error(`application is ${app.status}, not QUEUED`);
  const queue = createRunQueue(createRedis(process.env.REDIS_URL!, { blocking: true }));
  await enqueueApplicationRun(queue, db, id, app.attempt);
  console.log(`enqueued ${id} (attempt ${app.attempt})`);
  process.exit(0);
}
main();
