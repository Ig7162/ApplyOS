import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { getLatestTailored, getTailoringState } from "@/db/tailored-resumes";
import { bulletKeySchema } from "@/domain/bullet-rewrite";
import { readGeneration } from "@/domain/tailored-card-state";
import { getRedis } from "@/lib/queue-server";
import { readProposal, type Proposal } from "@/lib/rewrite-proposals";
import { verifySession } from "@/lib/session";
import type { TailorStatus } from "@/lib/tailor-status";

const query = z.object({ applicationId: z.string().uuid(), at: z.array(bulletKeySchema).max(20) });

/**
 * Where the tailored resume of one application stands, polled by its card while something is happening. Owner only.
 * Holds no resume text except a suggested bullet the card asked about.
 */
export async function GET(req: Request) {
  const { userId } = await verifySession();
  const params = new URL(req.url).searchParams;
  const parsed = query.safeParse({ applicationId: params.get("applicationId"), at: params.getAll("at") });
  if (!parsed.success) return new Response("Invalid request", { status: 400 });
  const { applicationId, at } = parsed.data;

  // Ownership first: nothing below is read for someone else's application.
  const app = await getOwnedLiveSummary(db, userId, applicationId);
  if (!app) return new Response("Not found", { status: 404 });
  const [row, state] = await Promise.all([getLatestTailored(db, userId, applicationId), getTailoringState(db, userId, applicationId)]);

  const proposals: Record<string, Proposal> = {};
  if (row && at.length > 0) {
    for (const key of at) {
      const proposal = await readProposal(getRedis(), row.id, key);
      if (proposal) proposals[key] = proposal;
    }
  }
  const body: TailorStatus = {
    generation: readGeneration(state?.generation ?? null, state?.updatedAt.getTime() ?? 0, Date.now()),
    rowId: row?.id ?? null,
    version: row?.updatedAt.getTime() ?? null,
    appStatus: app.status,
    resumeUsed: state?.resumeUsed ?? null,
    proposals: (await loadDemo(db, userId)).mask(proposals),
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
