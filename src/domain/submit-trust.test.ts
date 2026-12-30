import { describe, expect, it } from "vitest";
import { compareAnswers, asSeen } from "./answer-changes";
import { attachedResume, sourceLine, withAttachedFile } from "./answer-source";
import { draftBasis } from "./draft-basis";
import { reportEntry } from "./fill-report";
import { createPreparedCapture, findPrepared, relabelReplayed } from "./prepared";
import { resumeFileName } from "./resume-file-name";
import { sendLines } from "./send-facts";
import { vagueInAnswer, vagueInBullet } from "./vague-claims";

const KEY = "resumes/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.pdf";
const upload = (over: object = {}) => reportEntry({ label: "Resume/CV", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "Jane_Doe_Resume.pdf", ...over });
const text = (label: string, value: string, over: object = {}) => reportEntry({ label, kind: "text", required: true, outcome: "FILLED", source: "profile", value, ...over });

describe("resumeFileName", () => {
  it.each([
    ["Jane Doe", "resume.pdf", "Jane_Doe_Resume.pdf"],
    ["José Álvarez Núñez", "resume.docx", "Jose_Nunez_Resume.docx"],
    ["Mary-Kate O'Neil Jr.", "resume.pdf", "Mary-Kate_ONeil_Resume.pdf"],
    ["Cher", "resume.pdf", "Cher_Resume.pdf"],
    ["../../etc passwd", "resume.pdf", "etc_passwd_Resume.pdf"],
    ["王芳", "resume.pdf", "Resume.pdf"],
    ["", "odd", "Resume.pdf"],
  ])("%s + %s", (name, file, want) => expect(resumeFileName(name, file)).toBe(want));
});

describe("which resume went up", () => {
  const file = { name: "Jane_Doe_Resume.pdf", resume: { key: KEY, tailored: true } };

  it("is recorded only for the very file the run holds", () => {
    const e = withAttachedFile(upload(), file, "Acme");
    expect(e.from?.file).toEqual({ key: KEY, tailored: true, company: "Acme" });
    expect(sourceLine(reportEntry(e))).toBe("Tailored for Acme");
    expect(sourceLine(withAttachedFile(upload(), { ...file, resume: { key: KEY, tailored: false } }, "Acme"))).toBe("Your original");
    for (const other of [upload({ value: "Jane_Doe_Cover_Letter.pdf" }), upload({ outcome: "NEEDS_YOU", source: "none" }), text("Name", "Jane_Doe_Resume.pdf")]) {
      expect(withAttachedFile(other, file, "Acme")).toBe(other);
    }
    expect(withAttachedFile(upload(), { name: file.name }, "Acme").from).toBeUndefined();
  });

  it("never guesses: an older report says it does not know", () => {
    expect(sourceLine(upload())).toMatch(/didn't record which version/);
    expect(sourceLine(upload({ label: "Cover letter", value: "Jane_Doe_Cover_Letter.pdf" }))).toBe("Your cover letter");
    expect(attachedResume([upload()])).toMatchObject({ file: null });
    expect(attachedResume([text("Name", "Jane"), upload({ label: "Cover letter" })])).toBeNull();
    // A swap reported later wins.
    expect(attachedResume([withAttachedFile(upload(), { ...file, resume: { key: "a", tailored: false } }, "Acme"), withAttachedFile(upload(), file, "Acme")])?.file?.tailored).toBe(true);
  });
});

describe("compareAnswers", () => {
  const before = [text("City", "Raleigh"), text("Why us?", "I like  it."), text("Gender", "x", { source: "eeo" }), withAttachedFile(upload(), { name: "Jane_Doe_Resume.pdf", resume: { key: KEY, tailored: false } }, "Acme")];

  it("says nothing changed when only who wrote it, spacing or order did", () => {
    const again = [before[1]!, { ...before[0]!, from: { again: true as const } }, before[2]!, before[3]!].map((e) => ({ ...e, value: e.value?.replace("  ", " ") }));
    expect(compareAnswers(asSeen(before), again)).toEqual({ changes: [], hidden: ["Gender"] });
  });

  it("names a changed, a new and a missing answer, and another resume", () => {
    const now = [text("City", "Durham"), text("Pay", "50000"), withAttachedFile(upload(), { name: "Jane_Doe_Resume.pdf", resume: { key: KEY, tailored: true } }, "Acme"), reportEntry({ label: "Why us?", kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" })];
    const { changes } = compareAnswers(asSeen(before), now);
    expect(changes).toEqual([
      { label: "City", before: "Raleigh", after: "Durham" },
      { label: "Pay", after: "50000" },
      { label: "Why us?", before: "I like  it." },
      { label: "Gender", before: "filled, not shown here" },
    ]);
    const swapped = compareAnswers(asSeen([before[3]!]), [withAttachedFile(upload(), { name: "Jane_Doe_Resume.pdf", resume: { key: `${KEY}2`, tailored: true } }, "Acme")]);
    expect(swapped.changes).toEqual([{ label: "Resume/CV", before: "Your original", after: "Tailored for Acme" }]);
  });

  it("tells two fields with one label apart by their order", () => {
    const two = [text("Company", "A"), text("Company", "B")];
    expect(compareAnswers(asSeen(two), [text("Company", "A"), text("Company", "C")]).changes).toEqual([{ label: "Company", before: "B", after: "C" }]);
  });
});

describe("draftBasis", () => {
  const profile = "Built Playwright CI that cut release checks from 3 days to 4 hours\nPython\nUNC Wilmington";
  const posting = "Acme ships payroll software for small restaurants.";

  it("keeps the facts found in the profile or the post, apart, and drops the rest", () => {
    const answer = "I built Playwright CI at school, and payroll software for restaurants interests me. I know Python.";
    const basis = draftBasis(["experience[0].highlights: Built Playwright CI", "Skills: Python", "Ships payroll software for small restaurants", "Won a national Python award", "Studied at UNC Wilmington"], answer, profile, posting);
    expect(basis).toEqual({ profile: ["Built Playwright CI", "Python"], posting: ["Ships payroll software for small restaurants"] });
  });

  it("never lets a number in that the source does not hold", () => {
    expect(draftBasis(["Cut release checks from 9 days to 4 hours"], "I cut release checks.", profile)).toEqual({ profile: [], posting: [] });
  });
});

describe("vague claims", () => {
  it.each([
    ["Led a team to ship the CI pipeline", "Worked on the CI pipeline", ["Led a team to ship"]],
    ["Significantly improved release times", "Improved release times", ["Significantly improved release times"]],
    ["Built an industry-leading test suite", "Built a test suite", ["industry-leading test suite"]],
    ["Led the CI migration", "Led migration of CI", []],
    ["Reduced flaky tests, which led to faster releases", "Reduced flaky tests for faster releases", []],
    ["Built the CI pipeline with Playwright", "Built CI with Playwright", []],
    // Every word is near the original's, and the meaning is another: the real case.
    ["Built a support console, letting customers resolve issues directly in production", "Built a support console and launched it to a customer's production org", ["customers resolve issues directly in production"]],
    ["Built an export tool adopted by three teams", "Built an export tool", ["adopted by three teams"]],
    ["Built a console where customers track orders", "Built a console customers use to track their orders", []],
    ["Launched a support console to a customer's production org", "Built a support console and launched it to a customer's production org", []],
  ])("bullet: %s", (now, original, want) => expect(vagueInBullet(now, original)).toEqual(want));

  it("leaves an untouched bullet alone, whatever it says", () => {
    expect(vagueInBullet("Led a team of interns", "Led a team of interns")).toEqual([]);
  });

  it("flags only what is claimed of the candidate's own past", () => {
    const own = "Built CI with Playwright";
    expect(vagueInAnswer("I spearheaded our testing effort.", own)).toEqual(["spearheaded our testing effort"]);
    expect(vagueInAnswer("I want to learn from people who led great teams.", own)).toEqual([]);
    expect(vagueInAnswer("Your team led the move to open payroll.", own)).toEqual([]);
    expect(vagueInAnswer("I spearheaded our testing effort.", "Spearheaded testing")).toEqual([]);
  });
});

describe("an AI essay filled again", () => {
  it("keeps what it was based on and stays marked", () => {
    const from = { basis: { profile: ["Built CI"], posting: [] }, vague: ["led the migration"] };
    const essay = reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "AI_DRAFT", source: "ai", value: "I led the migration.", from });
    const [kept] = createPreparedCapture().answers([essay]);
    expect(kept).toMatchObject({ origin: "draft", wrote: from });
    const hit = findPrepared({ label: "Why us?", kind: "textarea" }, [kept!])!;
    const typed = reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "FILLED", source: "past_answer", value: "I led the migration." });
    expect(relabelReplayed(typed, hit.origin, hit.was, hit.typed, hit.wrote)).toMatchObject({ outcome: "AI_DRAFT", source: "ai", flag: "check", from });
    // Once the user rewrites it, none of that is about their words.
    expect(createPreparedCapture([kept!]).answers([{ ...essay, source: "you", outcome: "FILLED", value: "Mine." }])[0]).not.toHaveProperty("wrote");
  });
});

describe("the sheet before Submit", () => {
  it("names the resume, the AI answers and what is worth a second look", () => {
    expect(sendLines({ resume: "Tailored for Acme", ai: 4, toCheck: 1, changed: 2 })).toEqual(["Resume: Tailored for Acme", "4 answers by AI", "1 answer is marked “Check this”", "2 answers changed since you last looked"]);
    expect(sendLines({ resume: null, ai: 0 })).toEqual(["Resume: none on the form", "No answers by AI"]);
    expect(sendLines({})).toEqual(["Resume: ApplyOS didn't record which version"]);
  });
});
