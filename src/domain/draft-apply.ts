/**
 * One-tap "Apply it": the change a suggestion makes to a tailored resume, and the check that refuses it. Pure. Every
 * applied draft is re-linted like a typed edit; one level of undo is kept inside the content.
 */
import type { Fix } from "./job-fit-sim";
import { hasErrors, type LintIssue, type LintReport } from "./resume-lint";
import { addSkill, applyEdits, applyRewrite, cleanBullet, type TailoredBullet, type TailoredResume } from "./resume-tailor";

export type Apply =
  /** An accepted model rewrite of one bullet. */
  | { kind: "rewrite"; at: string; text: string }
  | { kind: "skill"; keyword: string }
  /** Moves a bullet to the top of its job or project. */
  | { kind: "top"; at: string }
  /** The user's own words, added to the end of a bullet like typed text. */
  | { kind: "append"; at: string; text: string }
  | { kind: "original"; at: string };

const entries = (c: TailoredResume) => [...c.experience, ...c.projects];

export const bulletAt = (content: TailoredResume, at: string): TailoredBullet | undefined =>
  entries(content).flatMap((e) => e.bullets.map((b) => [`${e.id}:${b.source}`, b] as const)).find(([key]) => key === at)?.[1];

export const appendOwnWords = (bullet: string, words: string): string => `${bullet.replace(/[\s.;,]+$/, "")}, ${cleanBullet(words).replace(/^[,;]\s*/, "")}`;

function change(content: TailoredResume, apply: Apply): TailoredResume | null {
  if (apply.kind === "skill") return addSkill(content, apply.keyword);
  const bullet = bulletAt(content, apply.at);
  if (!bullet) return null;
  if (apply.kind === "rewrite") return applyRewrite(content, apply.at, apply.text);
  if (apply.kind === "original") return applyEdits(content, { [apply.at]: bullet.original });
  if (apply.kind === "append") {
    const text = appendOwnWords(bullet.text, apply.text);
    return text.length > 600 ? null : applyEdits(content, { [apply.at]: text });
  }
  const top = <E extends { id: string; bullets: TailoredBullet[] }>(e: E): E => {
    const first = e.bullets.find((b) => `${e.id}:${b.source}` === apply.at);
    return first ? { ...e, bullets: [first, ...e.bullets.filter((b) => b !== first)] } : e;
  };
  return { ...content, experience: content.experience.map(top), projects: content.projects.map(top) };
}

/** The content with the change made and the way back stored, or null when it cannot be made. */
export function applyChange(content: TailoredResume, apply: Apply): TailoredResume | null {
  const next = change(content, apply);
  if (!next) return null;
  const { experience, projects, skills, confirmations } = content;
  return { ...next, undo: { experience, projects, skills, confirmations } };
}

export function undoApply(content: TailoredResume): TailoredResume | null {
  const { undo, ...rest } = content;
  return undo ? { ...rest, ...undo } : null;
}

export function withoutUndo(content: TailoredResume): TailoredResume {
  const next = { ...content };
  delete next.undo;
  return next;
}

/** Why an apply is refused: it would bring an error the draft did not have. Null = fine. */
export function refusal(before: LintReport, after: LintReport): string | null {
  if (!hasErrors(after)) return null;
  const same = (a: LintIssue, b: LintIssue) => a.at === b.at && a.code === b.code && a.message === b.message;
  return after.issues.find((i) => i.severity === "error" && !before.issues.some((old) => same(old, i)))?.message ?? null;
}

/** Job-fit fixes that are a bullet move, a supported skill or the user's own number; null = nothing to apply. */
export function fitApply(fix: Fix, content: TailoredResume, words?: string): Apply | null {
  if (fix.kind === "add_skill") return fix.term ? { kind: "skill", keyword: fix.term } : null;
  const found = entries(content)
    .flatMap((e) => e.bullets.map((b) => ({ at: `${e.id}:${b.source}`, text: b.text })))
    .find((b) => b.text === fix.bullet);
  if (!found) return null;
  if (fix.kind === "move_bullet" || fix.kind === "lead_with_number") return { kind: "top", at: found.at };
  if ((fix.kind === "record_number" || fix.kind === "ask_number") && words?.trim()) return { kind: "append", at: found.at, text: words };
  return null;
}
