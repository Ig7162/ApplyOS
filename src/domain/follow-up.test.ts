import { describe, expect, it } from "vitest";
import { answersItsOwn, followUpAt, followUpCondition, followUpGate, skipNote, type FollowUpField } from "./follow-up";

const yesNo: FollowUpField = { label: "Do you require sponsorship?", kind: "radio", options: ["Yes", "No"] };
const list: FollowUpField = { label: "How did you hear about us?", kind: "select", options: ["LinkedIn", "Other"] };
const gateOf = (child: string, parent: FollowUpField, answer: string[] | null) => followUpGate(followUpAt([parent, { label: child, kind: "text" }], 1)!.condition, parent, answer);

describe("follow-up questions", () => {
  it.each(["If yes, please explain", "If so, which one?", "If no, why not?", "If other, please specify", "If applicable, list them", "If you answered yes above, give details", "Please specify", "Please elaborate below", "Please explain"])("%s belongs to the question before", (l) => {
    expect(followUpCondition(l)).not.toBeNull();
  });

  it.each(["Please specify your expected salary", "Please specify the overall average grade (GPA) for your last degree", "Do you know someone here?", "If you are located in California, read this", "Notice period"])("%s is its own question", (l) => {
    expect(followUpCondition(l)).toBeNull();
  });

  it("opens and closes on the parent's answer", () => {
    expect(gateOf("If yes, explain", yesNo, ["No"])).toBe("UNMET");
    expect(gateOf("If yes, explain", yesNo, ["Yes"])).toBe("MET");
    expect(gateOf("If no, explain", yesNo, ["No"])).toBe("MET");
    expect(gateOf("If yes, explain", yesNo, null)).toBe("UNKNOWN");
    expect(gateOf("If yes, explain", list, ["LinkedIn"])).toBe("UNKNOWN");
    expect(gateOf("If other, please specify", list, ["LinkedIn"])).toBe("UNMET");
    expect(gateOf("Please specify", list, ["Other"])).toBe("MET");
    expect(gateOf("Please explain", yesNo, ["Yes"])).toBe("UNKNOWN");
  });

  it("handles negated conditions", () => {
    expect(gateOf("If you did not answer yes, explain", yesNo, ["No"])).toBe("MET");
    expect(gateOf("If you answered anything other than yes, explain", yesNo, ["Yes"])).toBe("UNMET");
    expect(gateOf("If your answer is not 'No', explain", yesNo, ["No"])).toBe("UNMET");
  });

  it("follow-ups in a row share one parent; a bare detail box needs a yes/no above it", () => {
    const rows = [yesNo, { label: "If yes, which?", kind: "text" }, { label: "If yes, when?", kind: "text" }, { label: "Details", kind: "text" }];
    expect(followUpAt(rows, 2)?.parent).toBe(0);
    expect(followUpAt(rows, 3)).not.toBeNull();
    expect(followUpAt([list, { label: "Details", kind: "text" }], 1)).toBeNull();
  });

  it("repeats only a bare yes or no", () => {
    expect(skipNote(["No"])).toBe("Skipped: doesn't apply, you answered No above");
    expect(skipNote(["F-1 visa holder"])).toBe("Skipped: doesn't apply to your answer above");
  });

  it("never copies the parent's yes or no, or the candidate's name", () => {
    expect(answersItsOwn({ label: "If no, explain your sponsorship needs", kind: "textarea" }, "No", "sponsorship")).toBe(false);
    expect(answersItsOwn({ label: "If yes, their full name", kind: "text" }, "Jane Doe", "fullName")).toBe(false);
    expect(answersItsOwn({ label: "If yes, your email", kind: "email" }, "a@b.co", "email")).toBe(true);
  });
});
