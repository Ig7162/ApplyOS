"use server";

import { revalidatePath } from "next/cache";
import { consumeGenerationQuota } from "@/lib/generation-quota";
import { clearPolish, writePolish } from "@/lib/portfolio-polish-store";
import { getRedis, getResumeTailorQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueuePortfolioPolish } from "@/queue/portfolio";

export async function polishAboutAction(): Promise<void> {
  const { userId } = await verifySession();
  if (!(await consumeGenerationQuota(getRedis(), `portfolio:${userId}`, 10)).allowed) {
    await writePolish(getRedis(), userId, { state: "FAILED", code: "TOO_MANY_THIS_HOUR" });
  } else {
    await writePolish(getRedis(), userId, { state: "QUEUED" });
    await enqueuePortfolioPolish(getResumeTailorQueue(), userId);
  }
  revalidatePath("/portfolio");
}

export async function ownSummaryAction(): Promise<void> {
  const { userId } = await verifySession();
  await clearPolish(getRedis(), userId);
  revalidatePath("/portfolio");
}
