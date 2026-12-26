import { answersItsOwn, followUpAt, followUpGate, skipNote, type Gate } from "@/domain/follow-up";
import { ruleNameFor, type MappingResult } from "@/domain/form-field-mapping";
import type { LearnedHit } from "@/domain/learned-answers";
import { withValues, type LocatedField } from "./recheck";
import type { PageLike } from "./types";

export interface ChildState {
  gate: Gate;
  /** Set when the condition is not met. */
  note?: string;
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
  const gate = followUpGate(found.condition, parent, answer);
  return { gate, ...(gate === "UNMET" ? { note: skipNote(answer) } : {}) };
}

/** What the rules may do with a follow-up, given where its condition stands. */
export function gatedResult(state: ChildState, field: LocatedField, result: MappingResult): MappingResult {
  const left: MappingResult = field.required ? { kind: "NEEDS_HUMAN", reason: "NO_ANSWER" } : { kind: "SKIP" };
  if (state.gate !== "MET") return left;
  if (result.kind !== "VALUE") return result;
  return answersItsOwn(field, result.value, ruleNameFor(field)) ? result : left;
}

/** Replay: the user's own answer may go back into a required follow-up; anything else only when the condition is met. */
export const mayReplay = (state: ChildState | null, required: boolean, origin: string): boolean =>
  state === null || state.gate === "MET" || (required && origin === "you");

/** The parked answer, unless the follow-up's gate refuses it. */
export function replayed<T extends LearnedHit>(state: ChildState | null, required: boolean, hit: T | null): T | null {
  const origin = hit && "origin" in hit && typeof hit.origin === "string" ? hit.origin : "you";
  return hit && mayReplay(state, required, origin) ? hit : null;
}
