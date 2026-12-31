/**
 * "Proof before Ready": the result of a second, independent read of the page before a run says a form is filled. Pure.
 * A form is called Ready to submit only with a proof of this attempt in which everything is proven (`isProven`). The
 * stored result holds counts and scrubbed labels, never a value. The values judged here are never logged.
 */
import { z } from "zod";
import { holdsCandidate, onlyContactLabels } from "./application-like";
import { reportLabelKey } from "./fill-recheck";
import { normalizeOptionText } from "./form-field-mapping";
import { holds } from "./held-answer";
import { scrubLabel } from "./label-safety";

export const PROOF_REASONS = ["EMPTY", "CHANGED", "ERROR", "NOT_CHECKED"] as const;
export type ProofReason = (typeof PROOF_REASONS)[number];

export const PAGE_PROBLEMS = ["DIALOG", "NEXT", "NO_SEND", "ERRORS", "CHANGING", "EARLIER_PAGE", "NOT_APPLICATION", "UNCHECKED"] as const;
export type PageProblem = (typeof PAGE_PROBLEMS)[number];

const MAX_FIELDS = 400;
const MAX_PAGES = 30;
const count = z.number().int().min(0).max(10_000);
const label = z.string().max(200);

const unprovenSchema = z.object({ label, reason: z.enum(PROOF_REASONS), required: z.boolean() });
export const pageProofSchema = z.object({
  page: z.number().int().min(1).max(100),
  required: count,
  /** Labels of the required answers that were checked and hold. */
  proven: z.array(label).max(MAX_FIELDS),
  unproven: z.array(unprovenSchema).max(MAX_FIELDS),
  optionalBlank: count,
  /** This page alone shows an application (domain/application-like.ts). */
  identity: z.boolean().optional(),
});
export type PageProof = z.infer<typeof pageProofSchema>;

export const proofResultSchema = z.object({
  required: count,
  proven: count,
  unproven: z.array(unprovenSchema).max(MAX_FIELDS),
  optionalBlank: count,
  problems: z.array(z.enum(PAGE_PROBLEMS)).max(PAGE_PROBLEMS.length),
  pages: z.array(pageProofSchema).max(MAX_PAGES),
  /** Judged by the rule that an email box alone is no application. Absent on older checks (`rejudged`). */
  application: z.boolean().optional(),
  at: z.string().datetime(),
});
export type ProofResult = z.infer<typeof proofResultSchema>;
export type Proof = ProofResult & { attempt: number };

/** One field as the page holds it at the time of the check. Holds personal data. */
export interface ProofField {
  label: string;
  kind: string;
  required: boolean;
  filled: boolean;
  /** The site marks it invalid or shows its own message beside it. */
  invalid?: boolean | undefined;
  /** Voluntary self-ID: checked for presence only, its value is never read. */
  eeo?: boolean | undefined;
  value?: string | readonly string[] | undefined;
  options?: readonly string[] | undefined;
}

/** What ApplyOS wrote into one field. Holds personal data. */
export interface Intended {
  label: string;
  /** Which of the fields with this label (0 = the first, in page order). */
  nth: number;
  kind: string;
  /** What was meant to be written; absent for a picker whose own wording is the answer. */
  expected?: readonly string[] | undefined;
  options?: readonly string[] | undefined;
  /** What the field showed when the self-check last read it. */
  seen?: readonly string[] | undefined;
}

/** Each field's place among those sharing its label. */
export function fieldKeys(fields: readonly { label: string }[]): string[] {
  const seen = new Map<string, number>();
  return fields.map((f) => {
    const key = reportLabelKey(f.label);
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    return `${nth}|${key}`;
  });
}
const intendedKey = (i: Intended): string => `${i.nth}|${reportLabelKey(i.label)}`;

const strings = (v: string | readonly string[] | undefined): string[] => (v === undefined ? [] : typeof v === "string" ? [v] : [...v]);
/** Kinds whose held value can be compared with what was meant. */
const EXACT: ReadonlySet<string> = new Set(["text", "textarea", "email", "tel", "url", "select", "radio", "yesno", "checkboxes"]);

function sameAsSeen(seen: readonly string[], held: readonly string[]): boolean {
  const fold = (all: readonly string[]) => all.map(normalizeOptionText).sort().join("\n");
  return fold(seen) === fold(held);
}

function judge(f: ProofField, wrote: Intended | undefined): ProofReason | null {
  if (f.invalid) return "ERROR";
  if (!f.filled) return f.required || wrote ? "EMPTY" : null;
  if (!wrote || f.eeo) return null;
  const held = strings(f.value);
  const comparable = wrote.expected && wrote.expected.length > 0 && EXACT.has(wrote.kind);
  if (comparable) {
    // Filled, yet the value cannot be read: nothing was compared.
    if (held.length === 0) return "NOT_CHECKED";
    return holds({ key: "", kind: wrote.kind, expected: wrote.expected, options: wrote.options }, { filled: true, value: held, options: f.options }) ? null : "CHANGED";
  }
  if (wrote.seen && wrote.seen.length > 0) return held.length > 0 && sameAsSeen(wrote.seen, held) ? null : held.length === 0 ? "NOT_CHECKED" : "CHANGED";
  return null;
}

const shownLabel = (text: string): string => reportLabelKey(scrubLabel(text)).slice(0, 200) || "A field with no name";

/** One page's fields against what was written. A written field that has left the page is not a lost answer. */
export function judgePage(fields: readonly ProofField[], intended: readonly Intended[], page: number): PageProof {
  const wrote = new Map(intended.map((i) => [intendedKey(i), i]));
  const keys = fieldKeys(fields);
  const out: PageProof = { page, required: 0, proven: [], unproven: [], optionalBlank: 0, ...(holdsCandidate(fields) ? { identity: true } : {}) };
  fields.slice(0, MAX_FIELDS).forEach((f, i) => {
    const reason = judge(f, wrote.get(keys[i] ?? ""));
    if (f.required) out.required += 1;
    else if (!f.filled) out.optionalBlank += 1;
    if (reason) out.unproven.push({ label: shownLabel(f.label), reason, required: f.required });
    else if (f.required) out.proven.push(shownLabel(f.label));
  });
  return out;
}

/** The required questions on a page, for comparing two reads of it. */
export const requiredSet = (fields: readonly ProofField[]): string => {
  const keys = fieldKeys(fields);
  return fields.flatMap((f, i) => (f.required ? [keys[i] ?? ""] : [])).sort().join("\n");
};

/** `seenElsewhere`: the candidate was on a page of this run that has no proof of its own. */
export function assembleProof(pages: readonly PageProof[], problems: readonly PageProblem[], at: Date, seenElsewhere = false): ProofResult {
  const sorted = [...pages].sort((a, b) => a.page - b.page).slice(0, MAX_PAGES);
  const sum = (pick: (p: PageProof) => number) => sorted.reduce((n, p) => n + pick(p), 0);
  // Nothing was read at all: that proves nothing.
  const empty = sum((p) => p.required + p.proven.length + p.unproven.length + p.optionalBlank) === 0;
  const stranger = !empty && !seenElsewhere && !sorted.some((p) => p.identity);
  const all = new Set<PageProblem>([...problems, ...(empty ? (["UNCHECKED"] as const) : []), ...(stranger ? (["NOT_APPLICATION"] as const) : [])]);
  return {
    required: sum((p) => p.required),
    proven: sum((p) => p.proven.length),
    unproven: sorted.flatMap((p) => p.unproven).slice(0, MAX_FIELDS),
    optionalBlank: sum((p) => p.optionalBlank),
    problems: PAGE_PROBLEMS.filter((p) => all.has(p)),
    pages: sorted,
    application: !empty && !stranger,
    at: at.toISOString(),
  };
}

export const uncheckedProof = (at: Date, earlier: readonly PageProof[] = []): ProofResult => assembleProof(earlier, ["UNCHECKED"], at);

/** A check stored before `application` was: one whose only question is an email or a phone number was never an application. */
export function rejudged(p: ProofResult): ProofResult {
  if (p.application !== undefined || p.optionalBlank > 0 || p.problems.includes("NOT_APPLICATION")) return p;
  const labels = p.pages.flatMap((page) => [...page.proven, ...page.unproven.map((u) => u.label)]);
  return onlyContactLabels(labels) ? { ...p, application: false, problems: PAGE_PROBLEMS.filter((x) => x === "NOT_APPLICATION" || p.problems.includes(x)) } : p;
}

/** Everything proven. The only thing "Ready to submit" may rest on. */
export function isProven(p: ProofResult | null | undefined): boolean {
  return !!p && p.problems.length === 0 && p.unproven.length === 0 && p.proven === p.required && p.pages.length > 0;
}

/** A proof counts only for the attempt it was taken in. */
export const currentProof = <T extends Proof>(proof: T | null | undefined, attempt: number): T | null => (proof && proof.attempt === attempt ? proof : null);

export const proofLine = (p: ProofResult): string => `${p.proven} of ${p.required} required answer${p.required === 1 ? "" : "s"} checked`;

export const REASON_TEXT: Record<ProofReason, string> = {
  EMPTY: "is empty",
  CHANGED: "changed after it was filled",
  ERROR: "shows an error",
  NOT_CHECKED: "couldn't be read",
};

export const PROBLEM_TEXT: Record<PageProblem, string> = {
  DIALOG: "A pop-up is over the form.",
  NEXT: "There is still a Next button to press.",
  NO_SEND: "No button to send it was found.",
  ERRORS: "The page shows an error.",
  CHANGING: "The form was still changing.",
  EARLIER_PAGE: "An earlier page was not checked.",
  NOT_APPLICATION: "This doesn't look like the application form: your name and resume aren't on it.",
  UNCHECKED: "Couldn't double-check this form.",
};

export const UNCHECKED_DETAIL = "Couldn't double-check this form. Look it over before you submit.";

/** What the handoff says when a proof falls short. */
export function proofDetail(p: ProofResult): string | null {
  if (isProven(p)) return null;
  const named = [...new Set(p.unproven.map((u) => `${u.label} (${REASON_TEXT[u.reason]})`))].slice(0, 12);
  const problems = p.problems.filter((x) => x !== "UNCHECKED").map((x) => PROBLEM_TEXT[x]);
  if (named.length === 0 && problems.length === 0) return UNCHECKED_DETAIL;
  return ["Couldn't double-check this form.", ...problems, ...(named.length > 0 ? [`Check: ${named.join("; ")}.`] : [])].join(" ").slice(0, 900);
}
