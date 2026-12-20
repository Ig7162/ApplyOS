import { z } from "zod";
import { createOutreachDraftSchema } from "@/domain/outreach-schemas";

function field(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

/** A blank field is "not given", so optional fields do not fail validation just because the input was left empty. */
function blankToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

/**
 * Turns the "write it yourself" form into a validated draft. The message the user types becomes the draft's text;
 * there is no model involved. Same rules as any other draft: single-line subject and name, https linkedin.com URLs,
 * no control characters.
 */
export function parseManualDraftForm(formData: FormData) {
  return createOutreachDraftSchema.safeParse({
    applicationId: blankToUndefined(field(formData, "applicationId")),
    channel: field(formData, "channel"),
    recruiterName: field(formData, "recruiterName"),
    recruiterEmail: blankToUndefined(field(formData, "recruiterEmail")),
    recruiterLinkedinUrl: blankToUndefined(field(formData, "recruiterLinkedinUrl")),
    subject: blankToUndefined(field(formData, "subject")),
    generatedMessage: field(formData, "message"),
  });
}

export type ManualDraftFieldErrors = Record<string, string[] | undefined>;

export function manualDraftFieldErrors(error: z.ZodError): ManualDraftFieldErrors {
  const errors = z.flattenError(error).fieldErrors as ManualDraftFieldErrors;
  // The form calls the textarea "message"; the schema calls it "generatedMessage".
  return { ...errors, message: errors.generatedMessage };
}
