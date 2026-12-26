import { z } from "zod";
import { RELATIONSHIPS } from "./company-match";

/** Validation for warm-intro contacts. Personal data: never log any of it. */

export const MAX_CONTACTS = 20_000;

export const REFERRAL_STATUSES = ["DRAFT", "SENT_BY_USER", "REPLIED", "REFERRED"] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

/** Only https linkedin.com/in/<name>, rewritten to one spelling; anything else is dropped (null). */
export function normalizeProfileUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  if (!/^([a-z]{2,3}\.)?linkedin\.com$/.test(url.hostname)) return null;
  const slug = /^\/in\/([^/]{1,200})\/?$/.exec(url.pathname)?.[1];
  return slug ? `https://www.linkedin.com/in/${slug.toLowerCase()}` : null;
}

/** One line, control characters removed, capped. */
export function cleanLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

const line = (max: number) => z.string().transform((v) => cleanLine(v, max));
const email = z.string().trim().toLowerCase().max(254).email();

const contactFields = {
  firstName: line(100),
  lastName: line(100),
  company: line(200),
  title: line(200),
};
const hasName = (c: { firstName: string; lastName: string }) => c.firstName !== "" || c.lastName !== "";

/** One imported row. A bad email or link is dropped; a row without a name is invalid. */
export const importedContactSchema = z
  .object({
    ...contactFields,
    profileUrl: z.string().transform(normalizeProfileUrl),
    email: z.string().transform((v) => email.safeParse(v).data ?? null),
    connectedOn: z.string().nullable(),
  })
  .refine(hasName);
export type ImportedContact = z.infer<typeof importedContactSchema>;

/** The add / edit form. Unlike an import, a bad email or link is reported to the user. */
export const contactInputSchema = z
  .object({
    ...contactFields,
    profileUrl: z
      .string()
      .trim()
      .max(500)
      .refine((v) => v === "" || normalizeProfileUrl(v) !== null, "Use an https://www.linkedin.com/in/… link, or leave it blank")
      .transform((v) => (v === "" ? null : normalizeProfileUrl(v))),
    email: z
      .string()
      .trim()
      .refine((v) => v === "" || email.safeParse(v).success, "Enter a valid email, or leave it blank")
      .transform((v) => (v === "" ? null : v.toLowerCase())),
    relationship: z.enum(RELATIONSHIPS),
    uncwAlum: z.boolean(),
    notes: z.string().trim().max(2000),
  })
  .refine(hasName, { path: ["firstName"], message: "Enter a name" });
export type ContactInput = z.infer<typeof contactInputSchema>;
