import { z } from "zod";

/**
 * Whether what a box shows is really nothing: widgets put prompts, masks, dial codes and "Select..." where a value
 * would go. Pure, and the ONE answer to "already filled?" for every page reader (and so for the self-check and the
 * required-field checks). The values are personal data: never logged, and dropped as soon as they are judged.
 */

export interface ShownOption {
  /** The option's `value` is "". */
  emptyValue?: boolean | undefined;
  disabled?: boolean | undefined;
  first?: boolean | undefined;
}

export interface Held {
  /** The box's value, or the chosen option's text. */
  value: string;
  /** placeholder, data-placeholder, aria-placeholder. */
  placeholders?: string[] | undefined;
  /** Still what the page was served with. */
  untouched?: boolean | undefined;
  /** A chosen <option>. */
  option?: ShownOption | undefined;
}

const fold = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

const MASK_RE = /^[\s_()[\]\-–—+./\\:#*•|]*$/;
const DATE_MASK_RE = /^(mm|dd|yy|yyyy)([\s./-]+(mm|dd|yy|yyyy))*$/i;
const PROMPT_RE = /^((select|choose)( (one|an option|a value))?\s*(\.\.\.|…)?|please (select|choose)\b.*|-{1,}\s*(select|choose|none|please select)\b.*)$/i;
const BARE_URL_RE = /^(https?:\/\/(www\.)?|www\.)$/i;
const PAY_LABEL_RE = /\b(salary|compensation|remuneration|wages?|pay|hourly rate)\b/i;
const ZERO_PAY_RE = /^\$?\s*0+([.,]0+)?$/;

/**
 * A placeholder that asks for something ("Enter your city", "First Name", "Your answer"). A bare sample ("New York",
 * "John") can be the candidate's real answer, so a value equal to one is left alone.
 */
const PROMPT_PLACEHOLDER_RE = /\b(enter|type|select|choose|search|pick|add|write|your|here|answer|optional|required|name|number|address|e-?mail|phone|url|link|city|country|date|e\.g|example|start typing)\b|\.\.\.|…|\?|[_@]|^https?|^www/i;

/** What a list shows when nothing was chosen, whatever its value says. A decline ("I don't wish to answer") is an answer. */
const NO_ANSWER_RE = /^(no answer( selected| provided)?|not specified|unspecified|none selected|no selection( made)?|nothing selected|not selected|no option selected)$/i;
export const isNoAnswer = (text: string): boolean => NO_ANSWER_RE.test(fold(text).replace(/^[^a-z]+|[^a-z]+$/g, ""));
const LIST_KINDS: ReadonlySet<string> = new Set(["select", "combobox"]);

/** A phone box holding only a dial code, or too few digits to be a number. */
const isBareDialCode = (v: string): boolean => /^[+\d\s()._-]+$/.test(v) && v.replace(/\D/g, "").length < 7;

/** An <option> that only asks for a choice. "None" as a real answer is not one. */
export function isPlaceholderOption(text: string, o: ShownOption): boolean {
  const t = fold(text);
  if (o.emptyValue || o.disabled || t === "") return true;
  if (PROMPT_RE.test(t) || isNoAnswer(t)) return true;
  return o.first === true && /^(-+.*-+|—.*—|—+)$/.test(t);
}

export function isEmptyValue(held: Held, field: { kind?: string | undefined; label?: string | undefined; required?: boolean | undefined } = {}): boolean {
  const v = held.value.replace(/\s+/g, " ").trim();
  if (held.option) return isPlaceholderOption(v, held.option);
  if (field.kind !== undefined && LIST_KINDS.has(field.kind) && isNoAnswer(v)) return true;
  if (v === "" || MASK_RE.test(v) || DATE_MASK_RE.test(v) || PROMPT_RE.test(v) || BARE_URL_RE.test(v)) return true;
  const echoes = (p: string): boolean => fold(p) === fold(v) && (PROMPT_PLACEHOLDER_RE.test(p) || fold(p) === fold((field.label ?? "").replace(/[*✱]/g, "")));
  if (held.placeholders?.some(echoes)) return true;
  if (field.kind === "tel" && isBareDialCode(v)) return true;
  return field.required === true && held.untouched === true && PAY_LABEL_RE.test(field.label ?? "") && ZERO_PAY_RE.test(v);
}

/** What a page reader sends beside `filled`, for `settleFilled`. */
export const heldSchema = z.object({
  value: z.string().max(400),
  placeholders: z.array(z.string().max(200)).max(3).optional(),
  untouched: z.boolean().optional(),
  option: z.object({ emptyValue: z.boolean().optional(), disabled: z.boolean().optional(), first: z.boolean().optional() }).optional(),
});

/** Applies the rule above to a field as read, and drops the value. */
export function settleFilled<T extends { filled: boolean; kind?: string | undefined; label?: string | undefined; required?: boolean | undefined; held?: Held | undefined; options?: string[] | undefined }>(field: T): Omit<T, "held"> {
  const { held, ...rest } = field;
  // Never an answer to choose ("No" must not land on "No answer").
  if (rest.options && rest.kind !== undefined && LIST_KINDS.has(rest.kind)) rest.options = rest.options.filter((o) => !isNoAnswer(o));
  return held && rest.filled && isEmptyValue(held, rest) ? { ...rest, filled: false } : rest;
}
