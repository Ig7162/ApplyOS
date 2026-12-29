/** Turning the /system download into test fixtures under src/worker/automation/real-forms. Pure. */
import { z } from "zod";
import { copyProblems, FORM_COPY_ATS, formCopyFieldSchema, MAX_FORM_COPY_BYTES, type FormCopyAts } from "./form-copy";
import { formFailureSchema, formFailuresSchema, MAX_FORM_FAILURES } from "./form-copy-lists";

export const manifestSchema = z.object({
  version: z.literal(1),
  copies: z
    .array(
      z.object({
        file: z.string().max(200),
        ats: z.enum(FORM_COPY_ATS),
        host: z.string().max(300),
        capturedAt: z.string().max(40),
        signature: z.string().regex(/^[0-9a-f]{8,64}$/),
        fields: z.array(formCopyFieldSchema).max(300),
        failures: formFailuresSchema.optional(),
      }),
    )
    .max(500),
});
export type FormManifest = z.infer<typeof manifestSchema>;

export const expectedSchema = z.object({
  /** False = a draft nobody has checked: only the safety rules can fail it. */
  reviewed: z.boolean(),
  /** "imitation" = written by us, not a copy of any real site. */
  source: z.enum(["captured", "imitation"]),
  ats: z.enum(FORM_COPY_ATS),
  /** A stand-in address of the right kind, so the same reader and filler are chosen. */
  url: z.string().url(),
  capturedAt: z.string().max(40),
  /** `readOnly`: a custom dropdown. A static copy has no site scripts, so it cannot open: only the reading is checked. */
  fields: z.array(formCopyFieldSchema.extend({ readOnly: z.boolean().optional() })).max(300),
  /**
   * What a live run could not fill. The replay makes these lists behave as recorded (real-forms-player.ts). `want`: the
   * field must end "filled", be left to the "user", or (its list was never seen) at least be "reached".
   */
  failures: z.array(formFailureSchema.extend({ want: z.enum(["filled", "user", "reached"]) })).max(MAX_FORM_FAILURES).default([]),
  /** What was NOT recorded but rebuilt by hand, and from what. */
  reconstructed: z.string().max(1000).optional(),
  /** Answers that must never appear. */
  wrong: z.array(z.object({ label: z.string(), value: z.string() })).max(300),
});
export type ExpectedForm = z.infer<typeof expectedSchema>;

export const REPLAY_URLS: Record<FormCopyAts, string> = {
  greenhouse: "https://job-boards.greenhouse.io/embed/job_app?for=example&token=1",
  ashby: "https://jobs.ashbyhq.com/example/00000000-0000-0000-0000-000000000000",
  lever: "https://jobs.lever.co/example/00000000-0000-0000-0000-000000000000",
  workday: "https://example.wd1.myworkdayjobs.com/en-US/careers/job/Engineer_R1/apply/applyManually",
  other: "https://careers.example.test/apply",
};

export function draftExpected(ats: FormCopyAts, capturedAt: string, fields: FormManifest["copies"][number]["fields"], source: ExpectedForm["source"] = "captured", failures: FormManifest["copies"][number]["failures"] = []): ExpectedForm {
  const plays = new Set(failures.filter((f) => f.list || f.covered).map((f) => f.label));
  return {
    reviewed: false, source, ats, url: REPLAY_URLS[ats], capturedAt,
    fields: fields.map((f) => (f.kind === "combobox" && !plays.has(f.label) ? { ...f, readOnly: true } : f)),
    failures: failures.map((f) => ({ ...f, want: f.kind === "combobox" && f.covered && !f.list ? ("reached" as const) : ("filled" as const) })),
    wrong: [],
  };
}

/** A directory name from our own parts only, never from a path inside the zip. */
export const formDirName = (host: string, signature: string): string =>
  `${host.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "form"}-${signature.slice(0, 8)}`;

export interface ImportPlan {
  forms: { ats: FormCopyAts; name: string; html: string; expected: ExpectedForm }[];
  refused: { file: string; why: string }[];
}

export function planImport(entries: readonly { path: string; content: string }[]): ImportPlan {
  const byPath = new Map(entries.map((e) => [e.path, e.content]));
  const manifest = manifestSchema.parse(JSON.parse(byPath.get("manifest.json") ?? "null"));
  const plan: ImportPlan = { forms: [], refused: [] };
  for (const copy of manifest.copies) {
    const html = byPath.get(copy.file);
    const problems = html === undefined ? ["it is missing"] : html.length > MAX_FORM_COPY_BYTES ? ["it is too big"] : copyProblems(html);
    // Field wording goes into expected.json, so it is held to the same rule.
    const lists = (copy.failures ?? []).flatMap((f) => [f.label, ...(f.list?.searches ?? []).flatMap((s) => [s.typed, ...s.options])]);
    const wording = copyProblems([...copy.fields.map((f) => f.label), ...lists].join("\n")).filter((p) => /email|phone/.test(p));
    const why = [...new Set([...problems, ...wording])];
    if (why.length > 0 || html === undefined) plan.refused.push({ file: copy.file, why: why.join(", ") });
    else plan.forms.push({ ats: copy.ats, name: `${formDirName(copy.host, copy.signature)}${copy.failures?.length ? "-failed" : ""}`, html, expected: draftExpected(copy.ats, copy.capturedAt, copy.fields, "captured", copy.failures) });
  }
  return plan;
}
