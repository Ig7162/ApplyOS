/** What the last question before Submit names: the resume and what the AI wrote. Pure, client safe. */
export interface SendFacts {
  /** "Tailored for Acme", "Your original"; null = none on the form; undefined = not known which. */
  resume?: string | null | undefined;
  /** Answers the AI wrote or chose. Undefined = the answers cannot be read. */
  ai?: number | undefined;
  /** Phrases or answers marked "Check this". */
  toCheck?: number | undefined;
  /** Answers that differ from the ones the user last looked at. */
  changed?: number | undefined;
}

export function sendLines(f: SendFacts): string[] {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return [
    f.resume === null ? "Resume: none on the form" : f.resume === undefined ? "Resume: ApplyOS didn't record which version" : `Resume: ${f.resume}`,
    ...(f.ai === undefined ? [] : [f.ai === 0 ? "No answers by AI" : n(f.ai, "answer by AI", "answers by AI")]),
    ...(f.toCheck ? [`${n(f.toCheck, "answer is", "answers are")} marked “Check this”`] : []),
    ...(f.changed ? [`${n(f.changed, "answer", "answers")} changed since you last looked`] : []),
  ];
}
