/**
 * For the answer receipt: what the page already held in fields the run did not write, read once and read-only, and
 * whether that differs from what the rules would have written. Self-ID is never read. Values are never logged.
 */
import { differsFromRule } from "@/domain/answer-source";
import type { AnswerFrom } from "@/domain/fill-report";
import type { MappingResult } from "@/domain/form-field-mapping";
import { withValues, type LocatedField } from "./recheck";
import type { PageLike } from "./types";

export interface PageAnswer {
  value?: string | readonly string[] | undefined;
  /** Set when the saved answer is something else. */
  site?: { had: string; mine: string };
}

/** Keyed by selector. A page that cannot be read gives nothing: the receipt then only says it was already filled. */
export async function readPageAnswers(
  page: PageLike,
  signal: AbortSignal,
  fields: ReadonlyArray<{ field: LocatedField; ruled: MappingResult }>,
): Promise<Map<string, PageAnswer>> {
  const out = new Map<string, PageAnswer>();
  if (fields.length === 0) return out;
  try {
    const read = await withValues(page, fields.map(({ field }) => ({ ...field, filled: true })));
    for (const [i, { field, ruled }] of fields.entries()) {
      const value = read[i]?.value;
      if (value === undefined || read[i]?.eeo) continue;
      const mine = differsFromRule(field, value, ruled);
      const had = [value].flat().join("; ");
      out.set(field.selector, { value, ...(mine === null ? {} : { site: { had: had.slice(0, 200), mine: mine.slice(0, 200) } }) });
    }
  } catch {
    signal.throwIfAborted();
  }
  return out;
}

/** The report fields an already-filled field adds: what the page holds, and a mark when it differs. */
export function pageReport(answer: PageAnswer | undefined): { value?: string | readonly string[]; flag?: "check"; from?: AnswerFrom } {
  if (!answer) return {};
  return {
    ...(answer.value === undefined ? {} : { value: answer.value }),
    ...(answer.site ? { flag: "check" as const, from: { site: answer.site } } : {}),
  };
}

/** The wording an answer was read as, and the saved answer an option was matched to. */
export function receiptFrom(readAs: string | undefined, closest: string | undefined): { from?: AnswerFrom } {
  if (!readAs && !closest) return {};
  return { from: { ...(readAs ? { readAs: readAs.slice(0, 200) } : {}), ...(closest ? { closest: closest.slice(0, 200) } : {}) } };
}
