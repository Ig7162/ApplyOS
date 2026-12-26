import { describe, expect, it } from "vitest";
import { collectLearned, findLearned, isLearnableQuestion, learnableValues, type CapturedAnswer, type LearnedAnswer } from "./learned-answers";

const saved = (over: Partial<LearnedAnswer> = {}): LearnedAnswer => ({ id: "a", labelKey: "preferred team", kind: "select", values: ["Platform"], ...over });
const q = { label: "Preferred team *", kind: "select", options: ["Platform", "Growth"] };

describe("findLearned", () => {
  it("matches the exact normalized label and returns the current option text", () => {
    expect(findLearned({ ...q, options: ["platform.", "Growth"] }, [saved()])).toEqual({ id: "a", value: "platform." });
    expect(findLearned({ ...q, label: "Preferred team (second)" }, [saved()])).toBeNull();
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
