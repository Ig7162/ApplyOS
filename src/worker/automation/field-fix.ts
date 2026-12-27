/**
 * "Inline fixes": writes ONE field the user answered in the review panel, during their wait. The adapter supplies the
 * fields, each with a `write` that goes through its guarded actor only (fill / selectOption / check, or that
 * react-select's option). Nothing here clicks anything else, presses a key or touches another field, and no value or
 * error message is ever logged.
 */
import type { FieldFocusOutcome } from "@/domain/field-focus";
import { reportLabelKey, type RecheckField } from "@/domain/fill-recheck";
import { exactOptionIndex } from "@/domain/learned-answers";
import { ActionError, type GuardedActor } from "./greenhouse/actions";
import type { FieldFixRequest, StepResult } from "./types";

export interface FixTarget {
  label: string;
  /** Self-ID fields are never written. */
  eeo: boolean;
  kind: string;
  /** Takes several values, so writing adds to what is there. */
  multi?: boolean | undefined;
  write(values: string[]): Promise<void>;
  /** Where it is on the page, for "scroll to this field" (field-focus.ts). */
  selector?: string | undefined;
  optionSelectors?: readonly string[] | undefined;
}

/** Adds the hooks to the handoffs that show a filled form. An adapter's own hook (set further in) wins. */
export async function* withFieldFix(
  steps: AsyncGenerator<StepResult>,
  fillField: (r: FieldFixRequest) => Promise<boolean>,
  focusField?: (label: string) => Promise<FieldFocusOutcome>,
): AsyncGenerator<StepResult> {
  for await (const step of steps) {
    const form = step.kind === "NEEDS_HUMAN" && (step.reason === "UNKNOWN_FIELD" || step.reason === "FINAL_REVIEW");
    const focus = form ? (step.focusField ?? focusField) : undefined;
    yield form ? { ...step, fillField: step.fillField ?? fillField, ...(focus ? { focusField: focus } : {}) } : step;
  }
}

const holds = (request: FieldFixRequest, field: RecheckField): boolean => {
  if (request.consent !== undefined) return field.filled;
  if (!field.filled || field.value === undefined) return false;
  const got = typeof field.value === "string" ? [field.value] : [...field.value];
  const [held = "", wanted = ""] = [got[0], request.values[0]].map((v) => v?.replace(/\r\n/g, "\n").trim());
  // A phone box may reformat what was typed, or add the country code.
  if (request.kind === "tel") return got.length === 1 && held.replace(/\D/g, "").endsWith(wanted.replace(/\D/g, ""));
  if (request.kind === "email") return got.length === 1 && held.toLowerCase() === wanted.toLowerCase();
  if (request.kind === "text" || request.kind === "textarea" || request.kind === "url" || request.kind === "date") {
    return got.length === 1 && held === wanted;
  }
  return request.values.every((v) => exactOptionIndex(got, v) !== null);
};

export async function fixField(
  request: FieldFixRequest,
  page: { targets(): Promise<FixTarget[]>; read(): Promise<RecheckField[]>; sleep?: (ms: number) => Promise<void> },
): Promise<boolean> {
  const sleep = page.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  try {
    const matches = (await page.targets()).filter((t) => reportLabelKey(t.label) === request.label);
    const [target] = matches;
    if (matches.length !== 1 || !target || target.eeo || target.kind !== request.kind) return false;
    // A lone box is only ever ticked as the user's consent, and only when the whole wording is still the same.
    if (request.kind === "checkbox" && (request.consent === undefined || target.label.replace(/\s+/g, " ").trim() !== request.consent)) return false;
    // Nothing is ever unticked or removed, so an answer in a many-valued field cannot be replaced.
    if (request.replace && (target.multi || target.kind === "checkboxes")) return false;
    await target.write(request.values);
    for (let i = 0; i < 2; i += 1) {
      const field = (await page.read()).find((f) => reportLabelKey(f.label) === request.label);
      if (field && holds(request, field)) return true;
      if (i === 0) await sleep(400);
    }
    return false;
  } catch {
    return false;
  }
}

export interface ActorField {
  selector: string;
  kind: string;
  options?: readonly string[] | undefined;
  optionSelectors?: readonly string[] | undefined;
  multi?: boolean | undefined;
}

/** The write of one field through GuardedActor (Greenhouse, and the generic filler's subclass of it). */
export function actorWrite(actor: GuardedActor, f: ActorField): (values: string[]) => Promise<void> {
  const boxFor = (value: string): string => {
    const selector = f.optionSelectors?.[exactOptionIndex([...(f.options ?? [])], value) ?? -1];
    if (!selector) throw new ActionError("NO_OPTION");
    return selector;
  };
  return async (values) => {
    const first = values[0] ?? "";
    if (values.length !== 1 && f.kind !== "checkboxes" && !(f.kind === "combobox" && f.multi)) throw new ActionError("REFUSED");
    switch (f.kind) {
      case "text":
      case "textarea":
      case "url":
      case "email":
      case "tel":
        return actor.fillText(f.selector, first, f.kind);
      case "select": {
        // Read again now: a list may have loaded since the fields were enumerated.
        const texts = (await actor.selectOptions(f.selector)) ?? f.options ?? [];
        const option = texts[exactOptionIndex(texts, first) ?? -1];
        if (option === undefined) throw new ActionError("NO_OPTION");
        return actor.selectNative(f.selector, option);
      }
      case "radio":
        return actor.checkRadio(boxFor(first));
      case "checkbox":
        // Only reached for a consent the user tapped (checked in fixField).
        return actor.checkBox(f.selector);
      case "checkboxes": {
        // Every box is found before the first is ticked.
        for (const selector of values.map(boxFor)) await actor.checkBox(selector);
        return;
      }
      case "combobox":
        for (const v of values) await actor.pickComboboxBy(f.selector, v, (texts) => exactOptionIndex(texts, v), f.multi === true);
        return;
      default:
        throw new ActionError("REFUSED");
    }
  };
}
