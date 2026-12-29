/**
 * Claims with no number and no technology in them ("led a team", "significantly improved") that the candidate's own words
 * do not show. The other checks cannot see these, so they are pointed out for the user to judge: nothing is ever reworded
 * or removed for one. Pure. Patterns, not proof.
 */
import { circumstancesIn, clauses, saidOfThemselves } from "./draft-circumstances";
import { VAGUE_MAX } from "./fill-report";

interface Vague {
  claim: RegExp;
  /** What in the candidate's own words shows it. */
  backing: RegExp;
}

const LED = /\b(led|lead|leader\w*|leading|spearhead\w*|headed|directed|director|managed|manager|management|overs(?:aw|ee\w*)|supervis\w*|mentor\w*|coach\w*|captain|president|chair\w*|orchestrat\w*|in charge)\b/i;

const VAGUE: readonly Vague[] = [
  // "Led the migration"; not "led to fewer bugs" or "led by a senior engineer".
  { claim: /\b(?:led|spearheaded|headed|oversaw|supervised|mentored|coached|orchestrated)\b(?! (?:to|by)\b)(?: [\w'’-]+){0,4}/i, backing: LED },
  { claim: /\b(?:managed|directed|leading)\b(?: [\w'’-]+){0,3} (?:teams?|people|engineers|developers|interns|students|projects?|efforts?|initiatives?)\b/i, backing: LED },
  { claim: /\b(?:single[- ]handedly|sole(?:ly)? (?:responsible|developer|engineer|owner|contributor)|(?:took|had|with) (?:full |complete |end[- ]to[- ]end )?ownership|owned (?:the|all|every|our)\b)(?: [\w'’-]+){0,3}/i, backing: /\b(single[- ]handed\w*|sole\w*|owned|owner\w*|alone|solo|by myself|on my own)\b/i },
  { claim: /\b(?:significant|substantial|dramatic|drastic|massive|vast|great)(?:ly|ally)? (?:improv|increas|reduc|decreas|accelerat|boost|cut|enhanc|streamlin)\w*(?: [\w'’-]+){0,3}/i, backing: /\b(significant|substantial|dramatic|drastic|massive|vast|great)(ly|ally)?\b/i },
  { claim: /\b(?:improv|increas|reduc|decreas|accelerat|boost|enhanc|streamlin)\w*(?: [\w'’-]+){0,4} (?:significantly|substantially|dramatically|drastically|massively|greatly)\b/i, backing: /\b(significant|substantial|dramatic|drastic|massive|great)(ly|ally)?\b/i },
  { claim: /\b(?:world[- ]class|industry[- ]leading|best[- ]in[- ]class|cutting[- ]edge|state[- ]of[- ]the[- ]art)\b(?: [\w'’-]+){0,2}/i, backing: /\b(world[- ]class|industry[- ]leading|best[- ]in[- ]class|cutting[- ]edge|state[- ]of[- ]the[- ]art)\b/i },
  { claim: /\b(?:key|critical|pivotal|instrumental|leading) (?:role|part|contributor|member)\b/i, backing: /\b(key|critical|pivotal|instrumental|leading) (role|part|contributor|member)\b/i },
];

const tidy = (phrase: string): string => phrase.replace(/\s+/g, " ").trim().slice(0, 80);

/** One phrase inside another says the same thing: the longer one is kept. */
function distinct(phrases: readonly string[]): string[] {
  const all = [...new Set(phrases.map(tidy))].filter(Boolean);
  return all.filter((p) => !all.some((o) => o !== p && o.toLowerCase().includes(p.toLowerCase()))).slice(0, VAGUE_MAX);
}

/** Phrases of an answer in the candidate's name that `own` (their bullets, projects, summary) does not show. */
export function vagueInAnswer(text: string, own: string): string[] {
  return distinct(
    clauses(text).flatMap((clause) =>
      VAGUE.flatMap(({ claim, backing }) => {
        const hit = claim.exec(clause);
        return hit && !backing.test(own) && saidOfThemselves(clause, hit.index) ? [hit[0]] : [];
      }),
    ),
  );
}

/** Phrases of a tailored resume line that the line it was made from does not show. */
export function vagueInBullet(text: string, original: string): string[] {
  if (text === original) return [];
  const hits = VAGUE.flatMap(({ claim, backing }) => {
    const hit = claim.exec(text);
    return hit && !backing.test(original) ? [hit[0]] : [];
  });
  return distinct([...hits, ...circumstancesIn(text, original)]);
}
