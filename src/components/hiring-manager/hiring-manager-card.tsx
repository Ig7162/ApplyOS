import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { demoHiringView } from "@/lib/demo-hiring";
import { getHiringView } from "@/lib/hiring-manager-service";
import { getRedis } from "@/lib/queue-server";
import { HiringManager } from "./hiring-manager";

export async function HiringManagerCard({ userId, applicationId, role }: { userId: string; applicationId: string; role: string }) {
  const view = await getHiringView(db, getRedis(), userId, applicationId);
  const demo = await loadDemo(db, userId);
  const shown = demoHiringView(demo, view);
  return shown ? <HiringManager applicationId={applicationId} role={role} initial={shown} readOnly={demo.on} /> : null;
}
