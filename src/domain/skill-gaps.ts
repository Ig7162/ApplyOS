/**
 * "Skill-to-offer": which technologies, missing from the user's own data, stand between them and the most good jobs.
 * Pure. "Missing" uses the tailored resume's vocabulary and support rules (resume-terms); fit is scoreFit.
 */
import type { JobCriteria } from "@/db/types";
import { bestScoreFit, type FitPosting, type FitProfile } from "./job-match";
import { extractTech } from "./job-signals";
import { findTerm, isSupported } from "./resume-terms";

/** A match at or above this counts as "good". */
export const GOOD_FIT = 60;
export const TOP_GAPS = 3;

export interface SkillGap {
  skill: string;
  /** Good matches that mention it. */
  inGood: number;
  /** Matches that would cross the user's fit threshold with it. */
  becomeStrong: number;
  /** Share of good matches, 0-100. */
  percent: number;
}

export interface SkillGapReport {
  goodMatches: number;
  threshold: number;
  gaps: SkillGap[];
}

export const isShown = (skill: string, evidence: string): boolean => isSupported(findTerm(skill) ?? { name: skill }, evidence);

export const withSkill = (profile: FitProfile, skill: string): FitProfile => ({ ...profile, skills: [...profile.skills, skill] });
export const withoutSkill = (profile: FitProfile, skill: string): FitProfile => ({
  ...profile,
  skills: profile.skills.filter((s) => !extractTech(s).includes(skill)),
});

/** `evidence` is everything the user has said about themselves (sourceText). */
export function rankSkillGaps(
  postings: readonly FitPosting[],
  input: { criteria: JobCriteria | readonly JobCriteria[]; profile: FitProfile; evidence: string; threshold: number },
  limit = TOP_GAPS,
): SkillGapReport {
  const { criteria, profile, evidence, threshold } = input;
  const scored = postings.map((posting) => ({ posting, fit: bestScoreFit(posting, criteria, profile).score }));
  const goodMatches = scored.filter((s) => s.fit >= GOOD_FIT).length;
  const bySkill = new Map<string, { inGood: number; weight: number; becomeStrong: number }>();
  const shown = new Map<string, boolean>();

  for (const { posting, fit } of scored) {
    for (const skill of new Set(posting.signals?.tech ?? [])) {
      let known = shown.get(skill);
      if (known === undefined) shown.set(skill, (known = isShown(skill, evidence)));
      if (known) continue;
      const row = bySkill.get(skill) ?? { inGood: 0, weight: 0, becomeStrong: 0 };
      if (fit >= GOOD_FIT) {
        row.inGood += 1;
        row.weight += fit / 100;
      }
      if (fit < threshold && bestScoreFit(posting, criteria, withSkill(profile, skill)).score >= threshold) row.becomeStrong += 1;
      bySkill.set(skill, row);
    }
  }

  const gaps = [...bySkill]
    .filter(([, r]) => r.inGood > 0)
    .sort(([a, x], [b, y]) => y.weight + y.becomeStrong - (x.weight + x.becomeStrong) || y.inGood - x.inGood || a.localeCompare(b))
    .slice(0, limit)
    .map(([skill, r]) => ({ skill, inGood: r.inGood, becomeStrong: r.becomeStrong, percent: Math.round((r.inGood / goodMatches) * 100) }));
  return { goodMatches, threshold, gaps };
}
