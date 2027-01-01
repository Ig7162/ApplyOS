/** Which of the user's resumes goes with a job. Pure; it only chooses between files they uploaded. */

export const MAIN_RESUME = "main";
export const MAIN_LABEL = "Main resume";
export const MAX_EXTRA_RESUMES = 4;
export const RESUME_LABEL_MAX = 40;

export interface ResumeOption {
  /** "main" or the extra resume's id. */
  id: string;
  label: string;
  tech: readonly string[];
}

export interface ResumePick {
  id: string;
  label: string;
  why: string;
  /** The user picked it. */
  chosen: boolean;
}

/** `options[0]` is the main resume, which wins ties. */
export function pickResume(postingTech: readonly string[], options: readonly ResumeOption[], choice: string | null): ResumePick {
  const mine = options.find((o) => o.id === choice);
  if (mine) return { id: mine.id, label: mine.label, why: "You chose it.", chosen: true };
  const wanted = [...new Set(postingTech.map((t) => t.toLowerCase()))];
  const score = (o: ResumeOption) => {
    const have = new Set(o.tech.map((t) => t.toLowerCase()));
    return wanted.filter((t) => have.has(t)).length;
  };
  const best = options.reduce((a, b) => (score(b) > score(a) ? b : a));
  const main = options[0]!;
  const why =
    wanted.length === 0
      ? "The post names no technologies."
      : best === main
        ? "No other resume matches the post better."
        : `It has ${score(best)} of the ${wanted.length} technologies in the post.`;
  return { id: best.id, label: best.label, why, chosen: false };
}
