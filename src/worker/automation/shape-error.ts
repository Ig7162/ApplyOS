import type { z } from "zod";

/**
 * Which part of a form's reading was refused ("[3].selector too_big"), for the log. Positions, our own field names and
 * codes only: never a label, a value or anything else from the page.
 */
export function shapeError(what: string, error: z.ZodError): Error {
  const where = error.issues.slice(0, 3).map((i) => `${i.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("")} ${i.code}`);
  return new Error(`${what} returned an unexpected shape: ${where.join("; ")}`);
}
