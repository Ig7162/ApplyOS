import { jobCriteriaSchema, type JobCriteria } from "@/db/types";

/** "a, b; c\nd" -> ["a","b","c","d"] (trimmed, blanks dropped, duplicates removed case-insensitively). */
export function splitList(value: FormDataEntryValue | null): string[] {
  if (typeof value !== "string") return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of value.split(/[,;\n]/)) {
    const t = part.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

export type CriteriaParse =
  | { ok: true; criteria: JobCriteria }
  | { ok: false; fieldErrors: Record<string, string[] | undefined> };

export function parseCriteriaForm(formData: FormData): CriteriaParse {
  const years = Number(formData.get("maxYears"));
  const parsed = jobCriteriaSchema.safeParse({
    titleKeywords: splitList(formData.get("titleKeywords")),
    requireAnyOf: splitList(formData.get("requireAnyOf")),
    excludeWords: splitList(formData.get("excludeWords")),
    cities: splitList(formData.get("cities")),
    states: splitList(formData.get("states")),
    includeRemote: formData.get("includeRemote") === "on",
    usOnly: formData.get("usOnly") === "on",
    maxYears: Number.isFinite(years) ? Math.trunc(years) : Number.NaN,
  });
  if (parsed.success) return { ok: true, criteria: parsed.data };
  const fieldErrors: Record<string, string[] | undefined> = {};
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] ?? "form");
    fieldErrors[key] = [...(fieldErrors[key] ?? []), key === "states" ? "Use two-letter codes, like NC." : issue.message];
  }
  return { ok: false, fieldErrors };
}
