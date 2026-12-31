import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { ANSWERS, TODAY } from "@/worker/automation/practice-forms/candidate";
import type { CandidateAnswers } from "./candidate-answers";
import { judgeChoice } from "./choice-claims";
import { draftEvidence, unsupportedClaim } from "./draft-claims";
import { mapField, type FieldKind } from "./form-field-mapping";
import { otherSource } from "./referral-source";
import { chooseSelectOption } from "./select-choice";

/** The third live round (December 28, evening): public wordings and option lists, the made-up candidate. */
const ask = (label: string, kind: FieldKind, options?: string[], more: Partial<CandidateAnswers> = {}) => {
  const r = mapField({ key: "k", label, kind, required: true, ...(options ? { options } : {}) }, { ...ANSWERS, ...more }, null, new Date(TODAY));
  return r.kind === "VALUE" ? r.value : r.kind;
};
const YN = ["Yes", "No"];

describe("a question about what they worked with is not about a past employer", () => {
  const saved = { previouslyEmployedAtEmployer: false, employerName: "Acme Roofing" };

  it.each([
    "Have you worked with APIs before?*",
    "Have you worked with Kubernetes before?",
    "Have you ever worked with React?",
    "Have you ever worked in a startup?",
    "Have you previously worked on a mobile app?",
    "Have you ever worked remotely?",
  ])("never a saved No: %s", (label) => {
    expect(ask(label, "radio", YN, saved)).toBe("NEEDS_HUMAN");
    expect(ask(label, "combobox", undefined, saved)).toBe("NEEDS_HUMAN");
  });

  it.each(["Have you worked with us before?", "Have you ever worked with us?", "Have you worked with Acme Roofing before?", "Have you ever worked at Acme Roofing?", "Have you previously worked for Acme Roofing?", "Have you ever worked for our company?"])("still answers: %s", (label) => {
    expect(ask(label, "radio", YN, saved)).toBe("No");
  });
});

describe("where they heard about it", () => {
  const OPTIONS = ["Career Fair", "ION Website", "University Job Board", "ION Employee", "Other"];

  it("does not take a university's job board for a saved job board", () => {
    expect(ask("How did you hear about ION?\u2731", "select", OPTIONS, { referralSource: "Job board" })).toBe("Other");
    // The list as the page has it right before writing.
    expect(chooseSelectOption("How did you hear about ION?", OPTIONS, "Job Board", { match: "contains" })).toBeNull();
  });

  it("still takes the same source in other words", () => {
    expect(ask("How did you hear about us?", "select", ["Company Website", "Online Job Board", "Other"], { referralSource: "Job board" })).toBe("Online Job Board");
    expect(ask("How did you hear about us?", "select", ["Job Board (LinkedIn, Indeed, etc.)", "Referral"], { referralSource: "LinkedIn" })).toBe("Job Board (LinkedIn, Indeed, etc.)");
    expect(ask("How did you hear about us?", "select", OPTIONS, { referralSource: "Career fair" })).toBe("Career Fair");
  });

  it("tells one kind of source from another", () => {
    for (const option of ["University Job Board", "Company job board", "Employee referral (job board)"]) expect(otherSource(option, "Job Board"), option).toBe(true);
    for (const option of ["Online Job Board", "Job board (Indeed, Glassdoor)"]) expect(otherSource(option, "Job Board"), option).toBe(false);
    expect(otherSource("University of North Carolina - Wilmington", "University of North Carolina Wilmington")).toBe(false);
    expect(otherSource("Computer Science", "Computer Science")).toBe(false);
  });
});

describe("what an AI answer may say", () => {
  const resume = resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] },
    work: [{ company: "Initech", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: ["Built Playwright tests that catch bugs before release", "Shipped a support tool used in production"] }],
    projects: [{ name: "Job Tracker", highlights: ["Built a REST API with FastAPI and Docker", "Deployed the web app on Azure"] }],
    skills: [{ name: "Tools", keywords: ["AWS", "Docker", "Git", "FastAPI"] }],
  });
  const evidence = draftEvidence(resume, undefined, [], new Date("2026-12-28T12:00:00Z"));
  const job = { company: "nCino", title: "Associate Software Engineer - AWS Platform" };
  const claim = (text: string) => unsupportedClaim(text, evidence, job);

  it("does not put a project on a cloud it only lists as a skill", () => {
    expect(claim("I am drawn to nCino\u2019s AWS Platform team because it lets me apply my cloud and full\u2011stack experience, such as building a FastAPI service that runs on AWS\u2011Ready infrastructure and using Docker.")).toBe("UNSUPPORTED_CIRCUMSTANCE");
    expect(claim("I built a FastAPI service and deployed it to AWS.")).toBe("UNSUPPORTED_CIRCUMSTANCE");
    expect(claim("I built a web app and deployed it on Azure.")).toBeNull();
    expect(claim("I have used AWS and Docker, and I built a REST API with FastAPI.")).toBeNull();
    expect(claim("I want to learn how your team runs services on AWS.")).toBeNull();
  });

  it("calls nothing production-grade that the resume does not", () => {
    expect(claim("I built production-grade APIs with FastAPI.")).toBe("UNSUPPORTED_CIRCUMSTANCE");
    expect(claim("My support tool is in production.")).toBeNull();
  });

  it("holds a picked sentence to the same rule", () => {
    const label = "Which best describes your experience with backend development and API integration?*";
    const options = ["I\u2019ve built and integrated production-grade APIs into existing systems.", "I\u2019ve built APIs in personal or school projects.", "I have not worked with APIs."];
    expect(judgeChoice({ label, options }, [options[0]!], evidence, job)).toEqual({ kind: "REFUSE" });
    expect(judgeChoice({ label, options }, [options[1]!], evidence, job).kind).toBe("KEEP");
    // The question the saved "No" answered wrongly: the resume says yes.
    expect(judgeChoice({ label: "Have you worked with APIs before?", options: YN }, ["Yes"], evidence, job)).toEqual({ kind: "KEEP", values: ["Yes"], check: false });
    expect(judgeChoice({ label: "Have you worked with APIs before?", options: YN }, ["No"], evidence, job)).toEqual({ kind: "REFUSE" });
  });
});

describe("saved answers that were missed", () => {
  it("reads GPA ranges written with < and >", () => {
    const GPA = ["< 3.0", "3.0-3.4", "3.5-3.8", "> 3.8"];
    const gpa = (value: string) => ask("What is your undergraduate GPA?\u2731", "radio", GPA, { gpa: value, history: undefined });
    expect([gpa("2.4"), gpa("3.0"), gpa("3.6"), gpa("3.9")]).toEqual(["< 3.0", "3.0-3.4", "3.5-3.8", "> 3.8"]);
    expect(gpa("3.8")).toBe("3.5-3.8");
    // Between two ranges: theirs.
    expect(gpa("3.45")).toBe("NEEDS_HUMAN");
  });

  it("picks the citizen's sentence from a list of explained statuses", () => {
    const label = "Which of the following best describes your current eligibility to work in the United States? Please select one answer *";
    const options = [
      "US Citizen: I am a United States citizen and am legally authorised to work in the US.",
      "US Permanent Resident (Green Card Holder): I hold permanent resident status and do not require employer sponsorship.",
      "Other Unrestricted Work Authorisation: I am legally authorised to work in the US without employer sponsorship now or in the future",
      "Temporary Work Visa (H-1B, L-1, O-1, TN, E-3, etc.): I am currently authorised to work in the US but would require employer sponsorship or a visa transfer to work for a new employer.",
      "Other: My work authorisation status is not covered by the options above",
    ];
    expect(ask(label, "radio", options, { usCitizen: true })).toBe(options[0]);
    expect(ask(label, "radio", options, { usCitizen: undefined, citizenshipCountries: undefined })).toBe("NEEDS_HUMAN");
  });

  it("answers how much travel, never more than was saved", () => {
    const label = "What level of travel are you willing and able to do for this role?*";
    const options = ["0% \u2013 I am not willing/able to travel for work", "Up to 10% \u2013 Occasional travel (e.g. for training or events)", "10% to 25% \u2013 Light travel", "25% to 50% \u2013 Moderate travel", "50% to 75% \u2013 Frequent travel", "75% to 100% \u2013 Heavy/regular travel, including overnight stays"];
    const travel = (travelPercent: 0 | 25 | 75 | 100) => ask(label, "radio", options, { setup: { ...ANSWERS.setup!, travelPercent } });
    expect([travel(0), travel(25), travel(75), travel(100)]).toEqual([options[0], options[2], options[4], options[5]]);
  });

  it("counts no internship as years after internships", () => {
    const label = "How many years of experience do you have as a professional software engineer (post internships)?*";
    const options = ["0 - 1", "1 - 2", "2 - 3", "3 - 4"];
    const job = (title: string) => ({ history: { work: [{ company: "Initech", title, startDate: "2023-06", endDate: null, highlights: [] }], education: [] } });
    expect(ask(label, "radio", options, job("Software Engineer Intern"))).toBe("0 - 1");
    expect(ask(label, "radio", options, job("Software Engineer"))).toBe("3 - 4");
    // Another title may still have been a software job.
    expect(ask(label, "radio", options, job("Research Assistant"))).toBe("NEEDS_HUMAN");
  });
});

describe("a very long school list", () => {
  it("finds the school at its end", () => {
    const schools = [...Array.from({ length: 2900 }, (_, i) => `School ${i}`), "University of North Carolina - Asheville", "University of North Carolina - Wilmington", "Wilmington College", "Wilmington University", "Other"];
    expect(ask("University\u2731", "select", schools, { school: "University of North Carolina Wilmington" })).toBe("University of North Carolina - Wilmington");
  });
});
