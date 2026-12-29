/**
 * What an AI answer is based on. The model lists the facts it used; that list is a claim like any other, so a fact is
 * kept only when its words stand in the candidate's own data or in the job post, and it has to do with the answer. Pure.
 */
import { BASIS_MAX, type AnswerFrom } from "./fill-report";

const STOP: ReadonlySet<string> = new Set(
  "the and for with from that this was were are has have had his her its their they them you your our not but into over using used uses use who which while where when than then also as at by in is it of on or to an a i my me we be been".split(" "),
);
/** "experience[0].highlights: Built CI", "Skills: Python": the name of the box, not the fact. */
const PATH_RE = /^\s*(?:DATA\.)?(?:candidate|job|experience|education|skills?|projects?|highlights?|summary|certifications?|technologies|posting|keywords?|commonAnswers)(?:[\w.[\]]*)\s*[:=-]\s*/i;

const stem = (w: string): string => w.replace(/(?:ing|ed|es|s)$/, "");
function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.]*/gu) ?? []).map((w) => w.replace(/\.+$/, "")).filter((w) => (w.length > 1 || /\d/.test(w)) && !STOP.has(w)).map((w) => (/\d/.test(w) || w.length < 5 ? w : stem(w)));
}

/** Most of the fact's words, and every number in it, stand in the source. */
function standsIn(fact: readonly string[], source: ReadonlySet<string>): boolean {
  const found = fact.filter((w) => source.has(w));
  return fact.every((w) => !/\d/.test(w) || source.has(w)) && found.length / fact.length >= 0.75;
}

export function draftBasis(usedFacts: readonly string[], answer: string, profile: string, posting = ""): NonNullable<AnswerFrom["basis"]> {
  const mine = new Set(words(profile));
  const theirs = new Set(words(posting));
  const said = new Set(words(answer));
  const basis = { profile: [] as string[], posting: [] as string[] };
  for (const raw of usedFacts) {
    const fact = raw.replace(PATH_RE, "").replace(/\s+/g, " ").trim();
    const w = words(fact);
    if (w.length === 0 || !w.some((x) => said.has(x))) continue;
    const list = standsIn(w, mine) ? basis.profile : standsIn(w, theirs) ? basis.posting : null;
    const shown = fact.length > 200 ? `${fact.slice(0, 199)}…` : fact;
    if (list && list.length < BASIS_MAX && !list.includes(shown)) list.push(shown);
  }
  return basis;
}
