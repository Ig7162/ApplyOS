import { isWorkStatusLabel } from "@/domain/work-status";
import { isReferralSourceLabel, normalizeLabel } from "@/domain/form-field-mapping";
import { answersItsOwn, followUpAt, followUpGate, isOtherOption, skipNote, type Gate } from "@/domain/follow-up";
import { ruleNameFor, type MappingResult } from "@/domain/form-field-mapping";
import type { LearnedHit } from "@/domain/learned-answers";
import { withValues, type LocatedField } from "./recheck";
import type { PageLike } from "./types";

export interface ChildState {
  gate: Gate;
  /** Set when the condition is not met. */
  note?: string;
  /** "If citizenship status Other, explain" with another status chosen: a box that insists gets "N/A". */
  notOtherStatus?: boolean;
  /** "Please specify" under "How did you hear" with its Other chosen: the saved source goes there in words. */
  askedSource?: boolean;
}

/**
 * For the follow-up at `index`: the parent's answer as the page holds it now (else what this run wrote), judged against
 * the condition. Null when the field is its own question. The answer is read and dropped, never logged.
 */
export async function followUpState(page: PageLike, fields: readonly LocatedField[], index: number, written?: (parent: number) => unknown): Promise<ChildState | null> {
  const found = followUpAt(fields, index);
  if (!found) return null;
  const parent = fields[found.parent];
  let answer: string[] | null = null;
  if (parent && !parent.eeoSection) {
    const [read] = await withValues(page, [{ ...parent, filled: true }]);
    const mine = written?.(found.parent);
    const value = read?.value ?? (typeof mine === "string" || Array.isArray(mine) ? (mine as string | string[]) : undefined);
    answer = value === undefined ? null : [value].flat();
  }
  const askedSource = parent !== undefined && isReferralSourceLabel(parent.label) && (answer ?? []).some(isOtherOption) && (found.condition.on === "other" || found.condition.on === "unclear");
  const gate = askedSource ? "MET" : followUpGate(found.condition, parent, answer);
  const notOtherStatus = gate === "UNMET" && found.condition.on === "other" && parent !== undefined && isWorkStatusLabel(normalizeLabel(parent.label));
  return { gate, ...(gate === "UNMET" ? { note: skipNote(answer) } : {}), ...(notOtherStatus ? { notOtherStatus } : {}), ...(askedSource ? { askedSource } : {}) };
}

/** The answer a required text box takes when its "Other" does not apply; null otherwise. */
export const notApplicableText = (state: ChildState, field: { required: boolean; kind: string; options?: readonly string[] | undefined }): string | null =>
  state.notOtherStatus && field.required && !field.options && (field.kind === "text" || field.kind === "textarea") ? "N/A" : null;

/** The saved source, in words, for the box under an "Other" source; null otherwise. Rules only: never a guess. */
export const otherSourceText = (state: ChildState, field: { kind: string; options?: readonly string[] | undefined }, source: string | undefined): string | null =>
  state.askedSource && source && !/^others?$/i.test(source.trim()) && !field.options && (field.kind === "text" || field.kind === "textarea") ? source : null;

/** What the rules may do with a follow-up, given where its condition stands. */
export function gatedResult(state: ChildState, field: LocatedField, result: MappingResult, source?: string): MappingResult {
  const heard = otherSourceText(state, field, source);
  if (heard) return { kind: "VALUE", value: heard };
  const left: MappingResult = field.required ? { kind: "NEEDS_HUMAN", reason: "NO_ANSWER" } : { kind: "SKIP" };
  const na = notApplicableText(state, field);
  if (na) return { kind: "VALUE", value: na, flag: "check" };
  if (state.gate !== "MET") return left;
  if (result.kind !== "VALUE") return result;
  return answersItsOwn(field, result.value, ruleNameFor(field)) ? result : left;
}

/** Replay: the user's own answer may go back into a required follow-up; anything else only when the condition is met. */
export const mayReplay = (state: ChildState | null, required: boolean, origin: string): boolean =>
  state === null || state.gate === "MET" || (required && origin === "you");

/**
 * The parked answer, unless today it would not go there: the follow-up's gate refuses it, or it was a rule's and
 * today's rules (`ruled`: they have an answer) no longer give the field the candidate's data. An unmarked "you" row
 * (stamped by a page read) does not count as typed at a gate.
 */
export function replayed<T extends LearnedHit>(state: ChildState | null, required: boolean, hit: T | null, ruled: boolean): T | null {
  if (!hit) return null;
  const origin = "origin" in hit && typeof hit.origin === "string" ? hit.origin : null;
  const typed = origin === null || ("typed" in hit && hit.typed === true);
  if (origin === "rules" && !ruled) return null;
  return mayReplay(state, required, typed ? "you" : origin === "you" ? "rules" : origin) ? hit : null;
}
