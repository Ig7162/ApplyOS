import { db } from "@/db";
import { getHiringView } from "@/lib/hiring-manager-service";
import { getRedis } from "@/lib/queue-server";
import { HiringManager } from "./hiring-manager";

export async function HiringManagerCard({ userId, applicationId, role }: { userId: string; applicationId: string; role: string }) {
  const view = await getHiringView(db, getRedis(), userId, applicationId);
  return view ? <HiringManager applicationId={applicationId} role={role} initial={view} /> : null;
}
