// src/domain/outreach-schemas.ts
import { z } from "zod";

/**
 * Rejects control characters. Single-line fields (subject, names) reject all of them, including CR/LF,
 * which blocks email header injection. Bodies may contain tab, LF and CR.
 */
export function hasControlChars(value: string, allowWhitespace: boolean): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x7f || code === 0x85 || code === 0x2028 || code === 0x2029) {
      if (!(allowWhitespace && code !== 0x7f)) return true;
      continue;
    }
    if (code < 0x20) {
      if (allowWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
      return true;
    }
  }
  return false;
}

export const singleLine = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((v) => !hasControlChars(v, false), "Must be a single line without control characters");

export const messageBody = z
  .string()
  .min(1)
  .max(10_000)
  .refine((v) => v.trim().length > 0, "Message must not be blank")
  .refine((v) => !hasControlChars(v, true), "Message contains control characters");

export const emailAddress = z.string().trim().toLowerCase().max(254).email();

export const linkedinUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && (url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com"));
    } catch {
      return false;
    }
  }, "Must be an https linkedin.com URL");

export const outreachChannelSchema = z.enum(["EMAIL", "LINKEDIN"]);

export const createOutreachDraftSchema = z
  .object({
    applicationId: z.string().uuid().optional(),
    channel: outreachChannelSchema,
    recruiterName: singleLine,
    recruiterEmail: emailAddress.optional(),
    recruiterLinkedinUrl: linkedinUrl.optional(),
    subject: singleLine.optional(),
    generatedMessage: messageBody,
    model: singleLine.optional(),
    promptVersion: singleLine.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.channel === "EMAIL" && !value.recruiterEmail) {
      ctx.addIssue({ code: "custom", path: ["recruiterEmail"], message: "EMAIL drafts need a recruiter email" });
    }
    if (value.channel === "EMAIL" && !value.subject) {
      ctx.addIssue({ code: "custom", path: ["subject"], message: "EMAIL drafts need a subject" });
    }
    if (value.channel === "LINKEDIN" && !value.recruiterLinkedinUrl) {
      ctx.addIssue({
        code: "custom",
        path: ["recruiterLinkedinUrl"],
        message: "LINKEDIN drafts need a LinkedIn profile URL",
      });
    }
  });
export type CreateOutreachDraftInput = z.infer<typeof createOutreachDraftSchema>;

/** `undefined` leaves a field unchanged; `null` clears it. The channel cannot be changed. */
export const editOutreachDraftSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    recruiterName: singleLine.optional(),
    recruiterEmail: emailAddress.nullable().optional(),
    recruiterLinkedinUrl: linkedinUrl.nullable().optional(),
    subject: singleLine.nullable().optional(),
    editedMessage: messageBody.nullable().optional(),
  })
  .refine(
    (v) =>
      v.recruiterName !== undefined ||
      v.recruiterEmail !== undefined ||
      v.recruiterLinkedinUrl !== undefined ||
      v.subject !== undefined ||
      v.editedMessage !== undefined,
    "Nothing to change",
  );
export type EditOutreachDraftInput = z.infer<typeof editOutreachDraftSchema>;

export const approveOutreachDraftSchema = z.object({
  draftId: z.string().uuid(),
  /** The content version the user was looking at when they clicked approve. */
  expectedVersion: z.number().int().positive(),
});
export type ApproveOutreachDraftInput = z.infer<typeof approveOutreachDraftSchema>;
