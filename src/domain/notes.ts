/** The user's own note and tags on an application. Pure. */
import { z } from "zod";
import { hasControlChars } from "./outreach-schemas";

export const NOTE_MAX = 2000;
export const TAG_MAX = 24;
export const TAGS_MAX = 8;

/** "a, b" to ["a", "b"]: trimmed, single-spaced, the first spelling of each kept. */
export function parseTags(text: string): string[] {
  const seen = new Map<string, string>();
  for (const raw of text.split(",")) {
    const tag = raw.replace(/\s+/g, " ").trim();
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  }
  return [...seen.values()];
}

export const notesInput = z.object({
  note: z
    .string()
    .transform((v) => v.replace(/\r\n?/g, "\n").trim())
    .pipe(z.string().max(NOTE_MAX, `Keep the note under ${NOTE_MAX} characters.`).refine((v) => !hasControlChars(v, true), "That note has characters that can't be saved."))
    .transform((v) => v || null),
  tags: z
    .string()
    .transform(parseTags)
    .pipe(
      z
        .array(z.string().max(TAG_MAX, `Keep each tag under ${TAG_MAX} characters.`).refine((v) => !hasControlChars(v, false), "That tag has characters that can't be saved."))
        .max(TAGS_MAX, `Use at most ${TAGS_MAX} tags.`),
    ),
});
