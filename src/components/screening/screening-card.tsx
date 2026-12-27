import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getRedis } from "@/lib/queue-server";
import { reportKeyring } from "@/lib/report-keyring";
import { getScreeningView } from "@/lib/screening-panel-service";
import { ScreeningPanel } from "./screening-panel";

/** `userId` must come from verifySession(). */
export async function ScreeningCard({ userId, applicationId }: { userId: string; applicationId: string }) {
  const view = await getScreeningView(db, getRedis(), userId, applicationId, reportKeyring());
  return view ? <ScreeningPanel applicationId={applicationId} initial={(await loadDemo(db, userId)).mask(view)} /> : null;
}
