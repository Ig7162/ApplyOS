import { describe, expect, it } from "vitest";
import { reportEntry } from "./fill-report";
import { groupHandoffs, type GroupCandidate } from "./handoff-groups";

const open = (label: string, kind = "text", options?: string[]) => reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", options });
const app = (id: string, minute: number, ...entries: GroupCandidate["entries"]): GroupCandidate => ({
  applicationId: id, company: `Co ${id}`, role: "Engineer", mode: "waiting", since: new Date(2026, 0, 1, 0, minute), entries,
});

describe("groupHandoffs", () => {
  it("needs two applications and matches on normalized label and kind family", () => {
    const groups = groupHandoffs([
      app("a", 1, open("Preferred team?"), open("Only here")),
      app("b", 2, open("Preferred  Team", "textarea"), open("Preferred team", "checkboxes", ["X"])),
    ]);
    expect(groups).toMatchObject([{ label: "Preferred team?", input: "text", members: [{ applicationId: "a" }, { applicationId: "b" }] }]);
    expect(groups).toHaveLength(1);
  });

  it("offers only the options every form has", () => {
    const [group] = groupHandoffs([app("a", 1, open("Team", "select", ["Web", "Infra", "Data"])), app("b", 2, open("Team", "radio", ["infra.", "web"]))]);
    expect(group).toMatchObject({ input: "select", options: ["Web", "Infra"] });
  });

  it("asks for text when a form's options are unknown, and drops a group that shares none", () => {
    expect(groupHandoffs([app("a", 1, open("Team", "select", ["Web"])), app("b", 2, open("Team", "combobox"))])).toMatchObject([{ input: "text", options: [] }]);
    expect(groupHandoffs([app("a", 1, open("Team", "select", ["Web"])), app("b", 2, open("Team", "select", ["Data"]))])).toEqual([]);
  });

  it("orders by size, then by longest waiting", () => {
    const groups = groupHandoffs([
      app("a", 1, open("Old pair")),
      app("b", 2, open("Old pair"), open("Trio")),
      app("c", 3, open("New pair"), open("Trio")),
      app("d", 4, open("New pair"), open("Trio")),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["Trio", "Old pair", "New pair"]);
  });

  it("leaves out what may not be answered here, or once for everyone", () => {
    const entries = [
      open("Signature"), open("Gender", "select", ["A"]), open("Do you have a security clearance?"), open("I agree to the terms", "checkbox"),
      open("Why do you want to work here?", "textarea"), open("Have you previously worked here?", "select", ["No"]), open("If yes, when?"),
      reportEntry({ label: "Optional", kind: "text", required: false, outcome: "NEEDS_YOU", source: "none" }),
      reportEntry({ label: "Done", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "x" }),
    ];
    expect(groupHandoffs([app("a", 1, ...entries), app("b", 2, ...entries)])).toEqual([]);
  });
});
