import "server-only";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getProfileFacts } from "@/db/tailored-resumes";
import { DEMO, demoLink } from "@/domain/demo-mask";
import { buildPortfolio, type Portfolio } from "@/domain/portfolio";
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
  const real = buildPortfolio(profile.source, { ...options, ...(about ? { about } : {}) });
  const { masker } = await loadDemo(db, userId);
  // Masked after building, so a link keeps its kind (and the checklist stays about the real profile).
  const portfolio: Portfolio = masker
    ? {
        ...masker.deep(real),
        name: DEMO.name,
        links: real.links.map((l) => ({ kind: l.kind, url: demoLink(l.url) })),
        ...(real.email ? { email: DEMO.email } : {}),
      }
    : real;
  return { portfolio, polish, polished: about !== undefined };
}
