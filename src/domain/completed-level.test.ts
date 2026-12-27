import { describe, expect, it } from "vitest";

import type { CandidateAnswers } from "./candidate-answers";
import { mapField, unfinishedNote } from "./form-field-mapping";

const NOW = new Date("2026-12-27T12:00:00Z");
const LABEL = "Highest Level of education completed";
const OPTIONS = ["High School", "Associate's Degree", "Bachelor's Degree", "Master's Degree"];
const bs = { institution: "U", degree: "Bachelor of Science", endDate: "2026-12" };
const school = { institution: "H", degree: "High School Diploma", endDate: "2022-06" };
const answers = (education: unknown[], extra: object = { setup: { highestCompletedEducation: "bachelor" } }) =>
  ({ fullName: "A B", email: "a@b.test", history: { work: [], education }, ...extra }) as CandidateAnswers;
const map = (a: CandidateAnswers, now = NOW) => mapField({ key: "k", label: LABEL, kind: "select", required: true, options: OPTIONS }, a, null, now);

describe("a completed level", () => {
  it("is never the degree still running, whatever /setup says", () => {
    expect(map(answers([bs])).kind).toBe("NEEDS_HUMAN");
    expect(unfinishedNote(LABEL, answers([bs]), NOW)).toBe("Your profile says you finish in December 2026");
    expect(mapField({ key: "k", label: "Have you completed a bachelor's degree?", kind: "radio", required: true, options: ["Yes", "No"] }, answers([bs]), null, NOW).kind).not.toBe("VALUE");
  });
  it("takes the highest finished level the data holds", () => {
    expect(map(answers([bs, school]))).toMatchObject({ kind: "VALUE", value: "High School" });
  });
  it("is the degree once its end month is over", () => {
    expect(map(answers([bs]), new Date("2027-01-02T00:00:00Z"))).toMatchObject({ value: "Bachelor's Degree" });
  });
  it("keeps a saved level below the running one", () => {
    const ms = { institution: "U", degree: "Master of Science", endDate: "2028-05" };
    expect(map(answers([ms]))).toMatchObject({ value: "Bachelor's Degree" });
  });
});

describe("years excluding internships", () => {
  const options = ["0", "1", "2", "3", "4", "5", "10+"];
  const label = "How many years of relevant work experience do you have (excluding internships)*";
  const years = (work: unknown[]) =>
    mapField({ key: "k", label, kind: "select", required: true, options }, { fullName: "A B", email: "a@b.test", history: { work, education: [] } } as unknown as CandidateAnswers, null, NOW);
  const intern = { company: "X", title: "Software Engineering Intern", startDate: "2024-05", endDate: "2024-08" };
  it("counts only the other jobs", () => {
    expect(years([intern, { company: "Y", title: "Co-op", startDate: "2023-01", endDate: "2023-12" }])).toMatchObject({ kind: "VALUE", value: "0" });
    expect(years([intern, { company: "Z", title: "Developer", startDate: "2020-01", endDate: "2021-12" }])).toMatchObject({ value: "2" });
  });
});
