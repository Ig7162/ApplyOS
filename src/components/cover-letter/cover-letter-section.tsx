import { db } from "@/db";
import { loadCoverView } from "@/lib/cover-letter-view";
import { CoverLetterCard } from "./cover-letter-card";

/** Server component. `userId` must come from verifySession() in the page that renders it. */
export async function CoverLetterSection({ userId, applicationId }: { userId: string; applicationId: string }) {
  const view = await loadCoverView(db, userId, applicationId);
  return view ? <CoverLetterCard applicationId={applicationId} view={view} /> : null;
}
