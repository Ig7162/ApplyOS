/** "Scroll to this field" in the live view: what the worker answers with. Positions only, never page content. */
import { z } from "zod";

/** In pixels of the remote screen. */
const rect = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() });

export const fieldFocusOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("FOUND"), rect, password: z.boolean() }),
  z.object({ status: z.literal("NOT_FOUND"), present: z.array(z.string()).optional() }),
]);
export type FieldFocusOutcome = z.infer<typeof fieldFocusOutcomeSchema>;

export const fieldFocusResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("FOUND"), rect, password: z.boolean() }),
  z.object({ status: z.literal("NOT_FOUND") }),
  z.object({ status: z.literal("OTHER_PAGE") }),
  z.object({ status: z.literal("REFUSED") }),
]);
export type FieldFocusResult = z.infer<typeof fieldFocusResultSchema>;

/**
 * A field that is not on screen: most of the form's other questions missing too means this is another page of it.
 * Otherwise it is simply one that cannot be found.
 */
export function missingStatus(reportLabels: readonly string[], present: readonly string[]): "OTHER_PAGE" | "NOT_FOUND" {
  const here = new Set(present);
  const found = reportLabels.filter((label) => here.has(label)).length;
  return reportLabels.length >= 3 && found * 2 < reportLabels.length ? "OTHER_PAGE" : "NOT_FOUND";
}

export const FOCUS_NOTES = {
  NOT_FOUND: "Couldn't find this field on the page. Scroll to find it.",
  OTHER_PAGE: "This field is on another page of the form.",
  REFUSED: "Can't go to that field right now.",
  NO_ANSWER: "No answer yet. Try again.",
} as const;
