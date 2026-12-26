import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getBriefView } from "@/lib/company-brief-service";
import { getRedis } from "@/lib/queue-server";
import { CompanyBrief } from "./company-brief";

export async function CompanyBriefCard({ userId, applicationId }: { userId: string; applicationId: string }) {
  const view = await getBriefView(db, getRedis(), userId, applicationId);
  return view ? <CompanyBrief applicationId={applicationId} initial={(await loadDemo(db, userId)).mask(view)} /> : null;
}
