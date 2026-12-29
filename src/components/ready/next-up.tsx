import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { db } from "@/db";
import { countPreparedForUser } from "@/db/prepared";
import { getReviewQueue } from "@/db/review-queue";
import { nextUp } from "@/domain/approve-form";
import { ActionBar } from "./ready-actions";

/** After a Submit, where Submit was: the next one waiting. `mask`: demo mode's (db/demo-mode.ts). */
export async function NextUp({ userId, applicationId, mask }: { userId: string; applicationId: string; mask: <T>(value: T) => T }) {
  const [queue, saved] = await Promise.all([getReviewQueue(db, userId), countPreparedForUser(db, userId)]);
  const open = mask(queue.awaiting)
    .filter((a) => a.reason === "FINAL_REVIEW" && a.id !== applicationId)
    .map((a) => ({ id: a.id, company: a.company, ready: a.proof?.proven === true }));
  const next = nextUp({ open, saved });
  return (
    <ActionBar>
      <div className="flex items-center gap-2 sm:justify-end">
        <Link href={`/applications/${applicationId}/live`} className={buttonClass("ghost", "min-h-12 whitespace-nowrap")}>Details</Link>
        <Link href={next?.href ?? "/review"} className={buttonClass(next ? "primary" : "secondary", "min-h-12 min-w-0 justify-center max-sm:flex-1")}>
          <span className="truncate">{next?.label ?? "All done. Back to Review"}</span>
        </Link>
      </div>
    </ActionBar>
  );
}
