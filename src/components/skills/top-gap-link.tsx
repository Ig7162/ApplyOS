import Link from "next/link";
import { db } from "@/db";
import { loadSkillGaps } from "@/db/skill-plans";

/** One line pointing at /skills. `userId` must come from verifySession(). Renders nothing without a gap. */
export async function TopGapLink({ userId }: { userId: string }) {
  const gap = (await loadSkillGaps(db, userId, new Date()))?.gaps[0];
  if (!gap) return null;
  return (
    <Link href="/skills" className="tap self-start text-sm text-link underline">
      Top skill gap: {gap.skill} (in {gap.percent}% of your good matches)
    </Link>
  );
}
