import { describe, expect, it } from "vitest";
import { normalizeLabel } from "./form-field-mapping";
import { collectLearned, findLearned, isLearnableQuestion, learnableValues, type CapturedAnswer, type LearnedAnswer } from "./learned-answers";

const saved = (over: Partial<LearnedAnswer> = {}): LearnedAnswer => ({ id: "a", labelKey: "preferred team", kind: "select", values: ["Platform"], ...over });
const q = { label: "Preferred team *", kind: "select", options: ["Platform", "Growth"] };

describe("findLearned", () => {
  it("matches the exact normalized label and returns the current option text", () => {
    expect(findLearned({ ...q, options: ["platform.", "Growth"] }, [saved()])).toEqual({ id: "a", value: "platform." });
    expect(findLearned({ ...q, label: "Preferred team (second)" }, [saved()])).toBeNull();
  });
  it("also under a wording that only adds words around the same question, the exact one first", () => {
    expect(findLearned({ ...q, label: "Please select your preferred team (select one)" }, [saved()])?.value).toBe("Platform");
    expect(findLearned({ ...q, label: "What is your preferred team?" }, [saved({ id: "b", values: ["Growth"], labelKey: "please select your preferred team" }), saved({ labelKey: "what is your preferred team" })])?.id).toBe("a");
    for (const label of ["Preferred team lead", "Second preferred team", "Team preferred by your manager"]) expect(findLearned({ ...q, label }, [saved()]), label).toBeNull();
  });
  it("keeps how the user rates themselves, on that very scale", () => {
    const label = "On a scale of 1-10, how would you rate your Python skills?";
    expect(isLearnableQuestion({ label, kind: "text" })).toBe(true);
    expect(isLearnableQuestion({ label: "Do you meet the minimum qualifications?", kind: "radio" })).toBe(false);
  });
  it("needs every saved value among the offered options", () => {
    expect(findLearned({ ...q, options: ["Platform Infra", "Growth"] }, [saved()])).toBeNull();
    const many = saved({ kind: "checkboxes", values: ["C#", "Go"] });
    expect(findLearned({ ...q, kind: "checkboxes", options: ["C", "C#", "Go"] }, [many])?.value).toEqual(["C#", "Go"]);
    expect(findLearned({ ...q, kind: "checkboxes", options: ["C", "Go"] }, [many])).toBeNull();
  });
  it("accepts compatible kinds only", () => {
    expect(findLearned({ label: q.label, kind: "combobox" }, [saved()])?.value).toBe("Platform");
    expect(findLearned({ label: q.label, kind: "radio", options: q.options }, [saved({ kind: "combobox" })])).not.toBeNull();
    expect(findLearned({ label: q.label, kind: "text" }, [saved()])).toBeNull();
    expect(findLearned({ ...q, kind: "checkboxes" }, [saved()])).toBeNull();
  });
});

describe("never learned", () => {
  it.each([
    ["Gender", "select"],
    ["Are you a protected veteran?", "radio"],
    ["I agree to the privacy policy", "select"],
    ["Please type your full name as your electronic signature", "text"],
    ["Today's date", "text"],
    ["Password", "text"],
    ["Desired salary", "text"],
    ["Email", "text"],
    ["Home address", "text"],
    ["Phone number", "tel"],
    ["Resume", "file"],
    ["Why do you want to work here?", "textarea"],
    ["Have you previously been employed by us?", "select"],
    ["If yes, please explain", "text"],
  ])("%s (%s)", (label, kind) => {
    expect(isLearnableQuestion({ label, kind })).toBe(false);
    const row = saved({ labelKey: label.toLowerCase(), kind: "text", values: ["x"] });
    expect(findLearned({ label, kind }, [row])).toBeNull();
  });

  // The first four are real ones that were offered as "kept for later forms".
  it.each([
    ["What got you excited about this role?", "text"],
    ["Please enter the job code number in the job posting", "text"],
    ["Do you have reliable transportation to South Campus?", "radio"],
    ["What is your classification?", "select"],
    ["What drew you to this team?", "select"],
    ["Which position are you applying for?", "select"],
    ["Are you able to commute to Durham, NC?", "yesno"],
    ["Can you work from our Raleigh office three days a week?", "radio"],
    ["Have you used our product?", "radio"],
  ])("about one job, so not kept, and one kept before is not used again: %s", (label, kind) => {
    expect(isLearnableQuestion({ label, kind })).toBe(false);
    expect(findLearned({ label, kind, options: ["Yes", "No"] }, [saved({ labelKey: normalizeLabel(label), kind: kind as LearnedAnswer["kind"], values: ["Yes"] })])).toBeNull();
  });

  it.each([
    ["How did you hear about this position?", "select"],
    ["Will you now or in the future require sponsorship to work for our company?", "radio"],
    ["Do you have a reliable means of transportation?", "radio"],
    ["Do you have experience with React?", "radio"],
    ["Do you live in North Carolina?", "radio"],
    ["Which shift do you prefer?", "select"],
    ["Years Of Travel Experience In Sales", "text"],
  ])("about the candidate, so still kept: %s", (label, kind) => {
    expect(isLearnableQuestion({ label, kind })).toBe(true);
  });

  it("skips essays and contact details in values", () => {
    expect(learnableValues(["x".repeat(201)], "text")).toBeNull();
    expect(learnableValues(["me@example.test"], "text")).toBeNull();
    expect(learnableValues(["910-555-0188"], "text")).toBeNull();
    expect(learnableValues(["Two weeks"], "text")).toEqual(["Two weeks"]);
  });
});

describe("collectLearned", () => {
  const field = { label: "Preferred team *", kind: "select", required: true, filled: true, eeo: false, value: "Growth", options: ["Platform", "Growth"] };

  it("keeps only open questions, latest value, and drops an emptied one", () => {
    const into = new Map<string, CapturedAnswer>();
    collectLearned(into, new Set(), [field]);
    expect(into.size).toBe(0);
    const open = new Set([field.label]);
    collectLearned(into, open, [field]);
    collectLearned(into, open, []); // confirmation page
    expect([...into.values()]).toMatchObject([{ labelKey: "preferred team", values: ["Growth"], optionsSeen: ["Platform", "Growth"] }]);
    collectLearned(into, open, [{ ...field, filled: false, value: undefined }]);
    expect(into.size).toBe(0);
  });

  it("never takes self-ID or consent fields", () => {
    const into = new Map<string, CapturedAnswer>();
    const fields = [
      { ...field, label: "Team", eeo: true },
      { ...field, label: "I acknowledge the notice" },
    ];
    collectLearned(into, new Set(fields.map((f) => f.label)), fields);
    expect(into.size).toBe(0);
  });
});
