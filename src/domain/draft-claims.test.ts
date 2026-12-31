import { dropSentences } from "./draft-repair";
import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildAiContext, buildWriteMessages, parseDraftBatch, parseWriteReply, type AiQuestion } from "./ai-answer";
import { draftEvidence, unsupportedClaim } from "./draft-claims";
import { buildCandidateAnswers } from "./candidate-answers";
import { resumeFactsSchema, workKey } from "./resume-facts";

const work = {
  company: "Acme Labs",
  title: "Software Engineer Intern",
  startDate: "2026-06",
  endDate: null,
  highlights: ["Built Playwright tests in Apex projects"],
};
const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Sam Lee", email: "sam@example.com", location: { country: "US" } },
  work: [work],
  education: [{ institution: "State University", degree: "BS", field: "Computer Science", endDate: "2026-12" }],
  skills: [{ name: "Languages", keywords: ["TypeScript", "Python"] }],
  projects: [{ name: "Tracker", highlights: ["Served 3 teams with a React app"] }],
});
const facts = resumeFactsSchema.parse({
  work: [{ key: workKey(work), technologies: ["Jira"], impacts: [{ bullet: work.highlights[0], impact: "cut test time by 40%" }] }],
  projects: [{ name: "Queue", technologies: ["Redis"], bullets: [{ text: "Wrote a job queue" }] }],
});
const context = buildAiContext({ resume, facts, answers: buildCandidateAnswers(resume, {}), job: { company: "Globex", title: "Cloud Engineer", posting: "We use AWS and Kubernetes." } });
const q: AiQuestion = { id: "d1", label: "Describe your experience", kind: "textarea", required: true, multi: false };
const check = (answer: string) => parseWriteReply(JSON.stringify({ answer, confidence: "high", usedFacts: [] }), q, context);

describe("drafts may only claim what the candidate's data shows", () => {
  it.each([
    ["I deployed cloud-native solutions on AWS.", "UNSUPPORTED_TECH"],
    ["I contributed to full-stack features using Node.js.", "UNSUPPORTED_TECH"],
    ["I know Kubernetes well.", "UNSUPPORTED_TECH"],
    ["I improved speed by 70%.", "UNSUPPORTED_NUMBER"],
    ["I have five years of experience.", "UNSUPPORTED_NUMBER"],
    ["At Acme Labs I built services in TypeScript.", "UNSUPPORTED_ATTRIBUTION"],
    ["During my internship I shipped React features.", "UNSUPPORTED_ATTRIBUTION"],
  ])("refuses %s", (answer, code) => {
    expect(check(answer)).toEqual({ kind: "UNSUPPORTED", code });
  });

  it.each([
    "I write TypeScript and Python, and built a React app that served 3 teams.",
    "At Acme Labs I wrote Playwright tests in Apex and cut test time by 40%.",
    "I track work in Jira and have used Redis.",
    "I want the Cloud Engineer role at Globex. I graduate in December 2026, after a Spring 2026 project.",
  ])("accepts %s", (answer) => {
    expect(check(answer).kind).toBe("DRAFT");
  });

  it("judges each draft of a batch on its own", () => {
    const raw = JSON.stringify({ answers: [
      { id: "d1", answer: "I use AWS daily.", confidence: "high", usedFacts: [] },
      { id: "d2", answer: "I use Python daily.", confidence: "high", usedFacts: [] },
    ] });
    const replies = parseDraftBatch(raw, [q, { ...q, id: "d2" }], context);
    expect(replies?.get("d1")).toEqual({ kind: "UNSUPPORTED", code: "UNSUPPORTED_TECH" });
    expect(replies?.get("d2")?.kind).toBe("DRAFT");
  });

  it("sends the facts, not the check's own copy, and tells the model the rules", () => {
    const [system, user] = buildWriteMessages(context, q);
    expect(system?.content).toContain("Never attribute a technology to a job or internship unless that role's own highlights name it");
    const data = JSON.parse(user!.content.slice("DATA:\n".length)) as { candidate: Record<string, unknown> };
    expect(data.candidate.otherTechnologies).toEqual(["Jira"]);
    expect(Object.keys(data.candidate)).not.toContain("evidence");
  });
});

describe("a technology tied to a project", () => {
  const evidence = draftEvidence(
    resumeDataSchema.parse({
      schemaVersion: 1,
      basics: { fullName: "Sam Lee", email: "sam@example.com", location: { country: "US" }, links: [] },
      work: [{ company: "Acme", title: "Software Engineer Intern", startDate: "2026-06", endDate: "2026-08", highlights: ["Monitored services with Datadog and Docker"] }],
    }),
    { work: [], projects: [{ name: "Smart Warehouse Inventory System", technologies: ["Python", "React", "PostgreSQL", "FastAPI"], bullets: [{ text: "Built a stock dashboard", impact: "" }] }] },
  );
  const claim = (text: string) => unsupportedClaim(text, evidence, { company: "Block", title: "Engineer" });

  it("drops the sentences that go on about a refused project sentence", () => {
    const tail = "I enjoy working with a team, asking questions early, writing things down clearly, and finishing what I start, and I would like to keep doing that in this role.";
    const rest = dropSentences(`Smart Warehouse was containerized with Docker. The project also used Datadog. ${tail} ${tail}`, (x) => x.includes("Docker"));
    expect(rest).not.toContain("Datadog");
  });
  it("is refused when that project's own data does not show it", () => {
    expect(claim("My Smart Warehouse project was containerized with Docker and monitored with Datadog.")).toBe("UNSUPPORTED_ATTRIBUTION");
    expect(claim("I built the Smart Warehouse project in Python, and monitored it with Datadog.")).toBe("UNSUPPORTED_ATTRIBUTION");
    expect(claim("I built the Smart Warehouse Inventory System. It was containerized with Docker.")).toBe("UNSUPPORTED_ATTRIBUTION");
  });

  it("passes when it does, and the job's own stays the job's", () => {
    expect(claim("I built the Smart Warehouse project with Python, React and FastAPI. At Acme I used Docker and Datadog.")).toBeNull();
  });
});
