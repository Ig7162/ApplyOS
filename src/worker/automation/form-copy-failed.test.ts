import { describe, expect, it } from "vitest";
import type { FormCopyRow } from "@/db/form-copies";
import { ListTrace } from "@/domain/form-copy-lists";
import { captureFormCopy } from "../xray/form-copy-page";
import { createFailedForms } from "./form-copy-failed";
import type { PageLike } from "./types";

const KNOWN = { identity: ["Zelda Quimby", "Harbor Labs"], place: ["Wilmington"] };
const WORKDAY = "https://acme.wd5.myworkdayjobs.com/en-US/External/job/x/apply";

function setup(url = "https://careers.example.test/apply") {
  const rows: FormCopyRow[] = [];
  const logs: string[] = [];
  const page = {
    url: () => url,
    evaluate: async (fn: unknown) => (fn === captureFormCopy ? { title: "Apply", body: { t: "body", a: {}, c: [{ t: "form", a: {}, c: [{ t: "input", a: { type: "text", value: "SECRET" }, c: [] }] }] } } : false),
  } as unknown as PageLike;
  return { rows, logs, forms: createFailedForms({ page, known: KNOWN, save: async (r) => void rows.push(r), log: (event) => void logs.push(event) }) };
}
const team = { label: "Team", kind: "combobox", required: true };
const failed = { selector: "#t", ...team, outcome: "DEGRADED:NO_OPTION" };

describe("keeping a form that failed", () => {
  it("keeps the page as it was before anything was written, and only once a field on it failed", async () => {
    const { rows, forms } = setup();
    await forms.seen([team, { label: "Name", kind: "text", required: true }]);
    await forms.failed({ ...failed, outcome: "FILLED" });
    expect(rows).toEqual([]);
    await forms.failed(failed);
    await forms.failed(failed);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ats: "other", fields: [team, { label: "Name" }], failures: [{ label: "Team", outcome: "DEGRADED:NO_OPTION" }] });
    expect(rows[0]!.html).toContain("<form>");
    expect(rows[0]!.html).not.toContain("SECRET");
  });

  it("never copies a page that already held an answer: the failed questions alone", async () => {
    const { rows, forms } = setup();
    await forms.seen([team, { label: "Name", kind: "text", required: true, filled: true }]);
    await forms.failed(failed);
    expect(rows[0]!.fields).toEqual([team]);
    expect(rows[0]!.html).not.toContain("<form>");
    expect(rows[0]!.html).toContain("Team");
  });

  it("says which open list covered a field, and nothing of the user's", async () => {
    const { rows, forms } = setup(WORKDAY);
    const trace = new ListTrace("prompt", ["UNC Wilmington"]);
    trace.saw("UNC Wilmington", ["Wilmington University"], { enter: true });
    trace.closed = "stayed";
    await forms.seen([]);
    await forms.failed({ ...failed, label: "School* (Education 1)", entry: true, widget: "prompt", list: trace.safe()! });
    await forms.failed({ ...failed, label: "Degree* (Education 1)", entry: true, widget: "dropdown", outcome: "DEGRADED:FAILED", cause: "COVERED_MENU" });
    expect(rows.at(-1)!.failures).toMatchObject([{ list: { closed: "stayed" } }, { covered: { cause: "COVERED_MENU", by: "School* (Education 1)" } }]);
    expect(rows.at(-1)!.html).toContain("Education 1");
    expect(rows[0]!.signature).toBe(rows[1]!.signature);
    expect(JSON.stringify(rows)).not.toMatch(/wilmington|unc\b/i);
  });

  it("hides a list that can say where someone lives, skips self-identification, and never throws", async () => {
    const { rows, logs, forms } = setup();
    const trace = new ListTrace("menu");
    trace.saw("", ["New Hanover", "Zelda Quimby County"]);
    await forms.failed({ ...failed, label: "Gender" });
    expect(rows).toEqual([]);
    await forms.failed({ ...failed, label: "County", list: trace.safe()! });
    expect(JSON.stringify(rows[0]!.failures)).not.toMatch(/hanover|zelda/i);
    const broken = createFailedForms({ page: { url: () => { throw new Error("gone"); } } as unknown as PageLike, known: KNOWN, save: async () => undefined, log: (event) => void logs.push(event) });
    await broken.failed(failed);
    expect(logs.at(-1)).toBe("failed_form.not_kept");
  });
});
