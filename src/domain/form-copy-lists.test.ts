import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { copyProblems } from "./form-copy";
import { expectedSchema } from "./form-copy-import";
import { answerWords, bareQuestion, failedFieldsPage, formFailureSchema, hideList, hideWords, ListTrace, ListTraces, MAX_LISTED } from "./form-copy-lists";
import { schoolShortNames } from "./form-field-mapping";

const UNCW = "University of North Carolina Wilmington";

describe("what a recorded list may say", () => {
  const words = answerWords([UNCW, "UNC Wilmington"]);

  it("keeps each word's place in the answer, never the word", () => {
    expect(words).toEqual(["north", "carolina", "wilmington", "unc"]);
    expect(hideWords("University of North Carolina - Wilmington", words)).toBe("University of {1} {2} - {3}");
    expect(hideWords("Univ of N Carol at Wilmington", words)).toBe("xxxx of X {2:5} at {3}".replace("xxxx", "Xxxx"));
    expect(hideWords("Duke University 27708", words)).toBe("Xxxx University 99999");
    // Said twice, it stays as it is.
    expect(hideWords("{1} {2:5} Duke", words)).toBe("{1} {2:5} Xxxx");
  });

  it("hides what was searched and what came back for it, and keeps the site's own unsearched list", () => {
    const trace = new ListTrace("prompt", [UNCW, ...schoolShortNames(UNCW), "Other"]);
    trace.saw("", ["Aalto University", "Abilene Christian University"]);
    trace.saw(UNCW, [], { enter: true, empty: true });
    trace.saw("Wilmington", ["Wilmington University", "UNC Wilmington Extension"], { enter: true });
    // The box is empty again, the list is still the last search's.
    trace.saw("", ["Wilmington University", "UNC Wilmington Extension"]);
    trace.saw("Other", []);
    trace.closed = "stayed";
    const safe = trace.safe()!;
    expect(formFailureSchema.shape.list.parse(safe)).toEqual(safe);
    expect(safe.closed).toBe("stayed");
    expect(safe.searches.map((s) => s.answer)).toEqual(["listed", "empty", "listed", "listed", "silent"]);
    expect(safe.searches[0]!.options).toEqual(["Aalto University", "Abilene Christian University"]);
    expect(safe.searches[4]!.typed).toBe("Other");
    expect(JSON.stringify(safe)).not.toMatch(/wilmington|carolina|north|unc|extension/i);
    expect(JSON.stringify(hideList(safe))).not.toMatch(/aalto|abilene/i);
  });

  it("caps a long list, the likely ones first", () => {
    const trace = new ListTrace("combobox", ["Zebra Falls"]);
    trace.saw("Zebra", [...Array.from({ length: 500 }, (_, i) => `Town ${i}`), "Zebra Falls"]);
    const [search] = trace.safe()!.searches;
    expect(search!.count).toBe(501);
    expect(search!.options).toHaveLength(MAX_LISTED);
    expect(search!.options.at(-1)).toBe("{1} {2}");
  });

  it("is kept for a field that failed, and forgotten once it is filled", async () => {
    const lists = new ListTraces();
    const trace = () => {
      const t = new ListTrace("menu");
      t.saw("", ["Yes", "No"]);
      return t;
    };
    await expect(lists.run("a", trace(), () => Promise.reject(new Error("no")))).rejects.toThrow();
    expect(lists.of("a")?.searches[0]?.options).toEqual(["Yes", "No"]);
    await lists.run("a", trace(), async () => undefined);
    expect(lists.of("a")).toBeUndefined();
    expect(new ListTrace("menu").safe()).toBeNull();
  });
});

describe("the page made of failed fields", () => {
  it("is what the GDIT replay is, and passes the library's own rules", () => {
    const dir = path.join(__dirname, "../worker/automation/real-forms/workday/imitation-gdit-school-list");
    const { failures } = expectedSchema.parse(JSON.parse(readFileSync(path.join(dir, "expected.json"), "utf8")));
    const html = failedFieldsPage(failures, true);
    expect(html).toBe(readFileSync(path.join(dir, "form.html"), "utf8"));
    expect(copyProblems(html)).toEqual([]);
  });

  it("escapes the question, and names it without its mark or panel", () => {
    const html = failedFieldsPage([{ label: 'Why <b>"us"</b>? *', kind: "text", required: true, outcome: "NOT_STUCK" }], false);
    expect(html).not.toContain("<b>");
    expect(copyProblems(html)).toEqual([]);
    expect(bareQuestion("School or University* (Education 2)")).toBe("School or University");
  });
});
