import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "./candidate-answers";
import { stoppedApplications, topQuestions } from "./handoff-killer";
import type { PastEntry, PastReport } from "./question-forecast";

const entry = (label: string, kind = "text", extra: Partial<PastEntry> = {}): PastEntry => ({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", ...extra });
const report = (applicationId: string, ...entries: PastEntry[]): PastReport => ({ applicationId, jobUrl: `https://${applicationId}.example.com/j`, company: "Acme", entries });
const answers = (extra: Partial<CandidateAnswers> = {}): CandidateAnswers => ({ fullName: "T P", email: "t@example.com", ...extra });
const run = (history: PastReport[], extra: Partial<Parameters<typeof topQuestions>[0]> = {}) => topQuestions({ history, learned: [], answers: answers(), ...extra });

describe("topQuestions", () => {
  it("counts distinct applications across sites, then by recency", () => {
    const got = run([
      report("a", entry("Favorite team *", "select"), entry("Newest once")),
      report("a", entry("Favorite team", "select")),
      report("b", entry("favorite team", "radio"), entry("Older once")),
      report("c", entry("Older once"), entry("Favorite team", "combobox", { options: ["Growth", "Core"] })),
    ]);
    expect(got.map((q) => [q.label, q.applicationIds.length])).toEqual([["Favorite team *", 3], ["Older once", 2], ["Newest once", 1]]);
    expect(got[0]).toMatchObject({ mode: "answer", kind: "select", options: ["Growth", "Core"], sourceApplicationId: "a" });
    expect(stoppedApplications(got)).toBe(3);
  });

  it("keeps the ten most frequent", () => {
    const many = Array.from({ length: 12 }, (_, i) => entry(`Question number ${i}`));
    expect(run([report("a", ...many)])).toHaveLength(10);
  });

  it("leaves out what was filled, files, and what is answerable now", () => {
    const got = run(
      [report("a",
        entry("Filled by rule", "text", { outcome: "FILLED", source: "profile" }),
        entry("Cover letter", "file"),
        entry("Favorite team", "select"),
        entry("Pronouns"),
        entry("Typed by me", "text", { outcome: "FILLED", source: "you" }),
      )],
      { learned: [{ id: "1", labelKey: "favorite team", kind: "radio", values: ["Core"] }], answers: answers({ pronouns: "they/them" }) },
    );
    expect(got.map((q) => q.label)).toEqual(["Typed by me"]);
  });

  it("splits off the ones only the user may do, with a reason", () => {
    const got = run([report("a",
      entry("Gender", "select"),
      entry("Signature"),
      entry("Why do you want to work here?", "textarea"),
      entry("I agree to the arbitration agreement", "checkbox"),
    )]);
    expect(got.map((q) => q.mode)).toEqual(["yourself", "yourself", "yourself", "yourself"]);
    expect(got.map((q) => (q.mode === "yourself" ? q.reason : ""))).toEqual([
      "Voluntary self-identification is always yours",
      "Signatures are always yours",
      "Written fresh for each job",
      "Agreements and statements to an employer are always yours",
    ]);
  });

  it("points at the empty profile field instead of asking", () => {
    const labels = ["Will you require sponsorship?", "Pronouns", "How did you hear about us?", "Which languages do you speak?", "Earliest start date", "GPA", "Location (City)", "Desired salary"];
    const got = run([report("a", ...labels.map((l) => entry(l)))]);
    expect(got.map((q) => (q.mode === "profile" ? q.fix.field : q.mode))).toEqual([
      "Sponsorship", "Pronouns", "How you hear about jobs", "Languages you speak", "Earliest start date", "GPA", "City", "Minimum salary",
    ]);
    expect(got[0]).toMatchObject({ fix: { href: "/profile?tab=answers#common-answers" } });
  });

  it("offers Yes/No for yes/no-looking questions", () => {
    const got = run([report("a", entry("Do you enjoy testing?", "radio"), entry("Do you prefer tabs or spaces?", "radio"))]);
    expect(got.map((q) => q.mode === "answer" && q.yesNo)).toEqual([true, false]);
  });
});
