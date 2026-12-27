import { isOpenDegreeChoice } from "@/domain/degree-choice";
import { degreeName } from "@/domain/form-field-mapping";
import type { RuleChoice } from "@/domain/form-field-mapping";
import {
  acceptEquivalent,
  askable,
  buildEquivalenceMessages,
  matchEquivalent,
  parseEquivalenceReply,
  type EquivalenceQuestion,
} from "@/domain/option-equivalence";
import type { AiSession } from "../ai/session";
import { ActionError } from "./greenhouse/actions";
import type { AutomationLog } from "./types";

/**
 * Fields whose saved answer matched no option: the deterministic matcher first, then one FAST call for what is left.
 * Writes only through the filler's own guarded actor. Logs counts only.
 */

export interface EquivalenceItem {
  key: string;
  choice: RuleChoice;
  options?: string[] | undefined;
  /** Reads the choices of a dropdown that only shows them once opened. */
  loadOptions?: (() => Promise<string[]>) | undefined;
  /** False: the answer is never put to the model (a past answer with no rule behind it). */
  model?: boolean | undefined;
  apply: (option: string) => Promise<void>;
}

/** Key -> the option text now written. */
export async function runEquivalenceStep(
  ai: AiSession | undefined,
  items: readonly EquivalenceItem[],
  opts: { signal: AbortSignal; log: AutomationLog },
): Promise<Map<string, string>> {
  const written = new Map<string, string>();
  if (items.length === 0) return written;
  const { signal } = opts;

  const write = async (item: EquivalenceItem, option: string): Promise<boolean> => {
    signal.throwIfAborted();
    try {
      await item.apply(option);
      written.set(item.key, option);
      return true;
    } catch (e) {
      signal.throwIfAborted();
      if (!(e instanceof ActionError)) throw e;
      return false;
    }
  };

  const rest: Array<{ item: EquivalenceItem; question: EquivalenceQuestion }> = [];
  for (const item of items) {
    signal.throwIfAborted();
    let options = item.options;
    if ((!options || options.length === 0) && item.loadOptions) {
      try {
        options = await item.loadOptions();
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof ActionError)) throw e;
        continue;
      }
    }
    if (!options || options.length === 0) continue;
    // A saved level and two degrees of that level: no wording match can say which the user holds.
    if (item.choice.rule === "degree" && !degreeName(item.choice.values[0] ?? "") && isOpenDegreeChoice("degree", options)) continue;
    const match = matchEquivalent(options, item.choice);
    if (match !== null) await write(item, match);
    else if (ai && item.model !== false && askable(item.choice, options)) {
      rest.push({ item, question: { id: `e${rest.length + 1}`, answer: item.choice.values[0] ?? "", options } });
    }
  }
  const byMatcher = written.size;

  let outcome: "OK" | "FAILED" | "NONE" = "NONE";
  if (ai && rest.length > 0) {
    const questions = rest.map((r) => r.question);
    const res = await ai.ask("FAST", buildEquivalenceMessages(questions), Math.min(1500, 300 + 80 * questions.length), signal);
    const accepted = res.ok ? parseEquivalenceReply(res.text, questions) : null;
    outcome = accepted ? "OK" : "FAILED";
    for (const { item, question } of rest) {
      const option = accepted?.get(question.id);
      if (option !== undefined && acceptEquivalent(item.choice, option)) await write(item, option);
    }
  }
  opts.log("ai.equivalence", { fields: items.length, matched: byMatcher, modelMatched: written.size - byMatcher, outcome });
  return written;
}
