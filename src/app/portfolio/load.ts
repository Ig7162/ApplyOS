import "server-only";
import { db } from "@/db";
import { getProfileFacts } from "@/db/tailored-resumes";
import { buildPortfolio } from "@/domain/portfolio";
import { isHonestAbout } from "@/domain/portfolio-polish";
import { polishFingerprint, readPolish } from "@/lib/portfolio-polish-store";
import { getRedis } from "@/lib/queue-server";

/** `userId` must come from verifySession(). The polish is optional: Redis being down only hides it. */
export async function loadPortfolio(userId: string, options: { showEmail: boolean; showGpa: boolean }) {
  const profile = await getProfileFacts(db, userId);
  if (!profile) return null;
  const polish = await readPolish(getRedis(), userId).catch(() => null);
  // Checked again against today's data before it is ever shown.
  const about =
    polish?.state === "DONE" && polish.fingerprint === polishFingerprint(profile.source) && isHonestAbout(polish.about, profile.source) ? polish.about : undefined;
  return { portfolio: buildPortfolio(profile.source, { ...options, ...(about ? { about } : {}) }), polish, polished: about !== undefined };
}
