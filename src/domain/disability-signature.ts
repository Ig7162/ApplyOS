/**
 * The name and date boxes of the voluntary self-identification of disability form (CC-305). Pure. They are signed only
 * under the user's "sign with my typed name" permission, with EEO consent recorded, and only beside a disability answer
 * this run filled from the user's own saved one. The answer itself is never changed or looked at here. Employee ID and
 * every other box stay as they were.
 */
import { formatSignatureDate } from "./acknowledgments";
import { normalizeLabel } from "./form-field-mapping";

export type DisabilityBox = "name" | "date";

const NAME_RE = /^(name|your name|full name|full legal name|signature|your signature|name signature|signature name)$/;
const DATE_RE = /^(date|todays date|today s date|date signed|signature date)$/;

/** Which signature box this label is, if it is one. The caller still has to know it belongs to that form. */
export function disabilityBox(label: string): DisabilityBox | null {
  const n = normalizeLabel(label.replace(/\([^)]*\)/g, " ").replace(/\b(mm|dd|yyyy)([/\-.](mm|dd|yyyy))+/gi, " "));
  return NAME_RE.test(n) ? "name" : DATE_RE.test(n) ? "date" : null;
}

export function isDisabilityQuestion(label: string, options?: readonly string[]): boolean {
  return /disabilit/i.test(label) || (options ?? []).some((o) => /disabilit/i.test(o));
}

interface Signer {
  autoESign?: boolean | undefined;
  eSignatureName?: string | undefined;
}

/** `eeo` is only ever present when the user's consent is recorded and their answers could be read. */
export function maySignDisability(answers: Signer, eeo: object | null | undefined): boolean {
  return Boolean(eeo) && answers.autoESign === true && Boolean(answers.eSignatureName);
}

/** What goes in the box: the saved signature name, or today in the box's shown format. */
export function disabilitySignatureValue(box: DisabilityBox, answers: Signer, input: { now: Date; hint?: string | undefined; timeZone?: string | undefined; native?: boolean | undefined }): string {
  if (box === "name") return answers.eSignatureName ?? "";
  return formatSignatureDate(input.native ? "yyyy-mm-dd" : input.hint, input.now, input.timeZone);
}
