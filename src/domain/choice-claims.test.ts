import { describe, expect, it } from "vitest";
import { ANSWERS, RESUME } from "@/worker/automation/practice-forms/candidate";
import { aiBlockReason, buildAiContext, judgedChoice, parseWriteReply, type AiQuestion, type KnownFacts } from "./ai-answer";

// The made-up candidate, with a few skills: a software intern since June 2026 whose degree ends in December 2026.
const RESUME_WITH_SKILLS = { ...RESUME, skills: [{ name: "Languages", keywords: ["Python", "TypeScript", "C++"] }], education: RESUME.education.map((e) => ({ ...e, endDate: "2099-05" })) };
const context = buildAiContext({ resume: RESUME_WITH_SKILLS, answers: ANSWERS, job: { company: "Globex", title: "Software Engineer" } });
const facts: KnownFacts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
const YES_NO = ["Yes", "No"];

const judge = (label: string, answer: string | string[], options: string[] = YES_NO) => {
  const chosen = [answer].flat();
  const v = judgedChoice({ label, options, multi: Array.isArray(answer) }, chosen, context);
  return v.kind === "REFUSE" ? "REFUSE" : v.check ? "CHECK" : "KEEP";
};

describe("a yes or no the AI picked", () => {
  it.each([
    ["Do you have experience with Python?", "Yes", "KEEP"],
    ["Do you have experience with Python or Go?", "Yes", "KEEP"],
    ["Do you have experience with Python and Kubernetes?", "Yes", "REFUSE"],
    ["Do you have experience with Kubernetes?", "Yes", "REFUSE"],
    // The live rounds: a "No" about something the candidate does list, or has simply not mentioned.
    ["Do you have experience with C++?", "No", "REFUSE"],
    ["Do you have experience with Kubernetes?", "No", "REFUSE"],
    ["Do you have 3+ years of professional experience?", "Yes", "REFUSE"],
    ["Do you have at least 1 year of experience with Python?", "Yes", "REFUSE"],
    ["Have you worked in healthcare?", "Yes", "REFUSE"],
    ["Do you have a bachelor's degree in Computer Science?", "Yes", "REFUSE"],
    ["Do you have a master's degree?", "Yes", "REFUSE"],
    ["Do you hold any AWS certifications?", "Yes", "REFUSE"],
  ])("%s %s: %s", (label, answer, verdict) => {
    expect(judge(label, answer)).toBe(verdict);
  });

  it("keeps what no resume can show, marked for the user to check", () => {
    expect(judge("Are you comfortable working in a fast-paced team?", "Yes")).toBe("CHECK");
    expect(judge("Would you be excited to work with Kubernetes?", "Yes")).toBe("CHECK");
  });

  it("refuses a yes that goes on to claim a technology the candidate lacks", () => {
    expect(judge("Which describes you?", "Yes, I use Terraform daily", ["Yes, I use Terraform daily", "No"])).toBe("REFUSE");
  });
});

describe("options the AI picked", () => {
  it("refuses an experience level, a number of years and 'no experience'", () => {
    expect(judge("What is your experience with C++?", "No experience", ["No experience", "Beginner", "Advanced"])).toBe("REFUSE");
    expect(judge("What is your experience with Python?", "Advanced", ["No experience", "Beginner", "Advanced"])).toBe("REFUSE");
    expect(judge("How many years have you used Python?", "3-5 years", ["0-2 years", "3-5 years"])).toBe("REFUSE");
  });

  it("drops only the technologies the candidate lacks from a choose-all list", () => {
    const v = judgedChoice({ label: "Which of these have you used?", options: ["Python", "AWS", "TypeScript"], multi: true }, ["Python", "AWS"], context);
    expect(v).toEqual({ kind: "KEEP", values: ["Python"], check: true });
  });

  it("refuses 'None of the above' when the list names something they have", () => {
    expect(judge("Which languages do you know?", "None of the above", ["Python", "Rust", "None of the above"])).toBe("REFUSE");
  });

  it("never lets a legal standing through, whatever the question said", () => {
    expect(judge("Which applies to you?", "U.S. Citizen", ["U.S. Citizen", "Other"])).toBe("REFUSE");
  });

  it("leaves an ordinary choice alone", () => {
    expect(judge("Which team interests you most?", "Backend", ["Backend", "Frontend"])).toBe("KEEP");
  });
});

describe("a yes or no the AI typed", () => {
  const box: AiQuestion = { id: "q", label: "Do you have experience with Kubernetes?", kind: "text", required: true, multi: false };
  const typed = (q: AiQuestion, answer: string) => parseWriteReply(JSON.stringify({ answer, confidence: "high", usedFacts: [] }), q, context);

  it("is refused when the data does not show it", () => {
    expect(typed(box, "Yes")).toEqual({ kind: "UNSUPPORTED", code: "UNSUPPORTED_ANSWER" });
    expect(typed(box, "No")).toEqual({ kind: "UNSUPPORTED", code: "UNSUPPORTED_ANSWER" });
  });
  it("is kept when it does", () => {
    expect(typed({ ...box, label: "Do you have experience with Python?" }, "Yes")).toMatchObject({ kind: "DRAFT", confidence: "high" });
  });
});

describe("drafts that claim more than the resume", () => {
  const essay: AiQuestion = { id: "q", label: "Why do you want to work here?", kind: "textarea", required: true, multi: false };
  const drafted = (answer: string) => parseWriteReply(JSON.stringify({ answer, confidence: "high", usedFacts: [] }), essay, context).kind;

  it.each([
    "I have several years of experience building software.",
    "I am an expert in Python and enjoy solving problems.",
    "I have extensive experience with Python.",
    "I have been a daily user of Globex for years and love it.",
    "As a long-time customer, I know the product well.",
  ])("refuses: %s", (text) => {
    expect(drafted(text)).toBe("UNSUPPORTED");
  });
  it.each(["I want to become an expert in Python over the next few years.", "I built a test suite at Harbor Labs and would like to do more of that at Globex."])("keeps: %s", (text) => {
    expect(drafted(text)).toBe("DRAFT");
  });
});

describe("questions the AI is never asked", () => {
  const ask = (label: string, kind: AiQuestion["kind"] = "radio", options: string[] | undefined = YES_NO) => aiBlockReason({ label, kind, ...(options ? { options } : {}) }, facts);
  it.each([
    ["Do you meet all of the requirements for this position?", "NOT_ESTABLISHED"],
    ["If offered the position, how soon would you be able to start?", "DATE"],
    ["Do you have any deadlines or timeline considerations we should be aware of?", "DATE"],
  ])("%s", (label, reason) => {
    expect(ask(label)).toBe(reason);
  });
  it("a headline, where it would write the job's own title", () => {
    expect(ask("Headline", "text", undefined)).toBe("NOT_ESTABLISHED");
  });
  it("a list of legal standings under a harmless question", () => {
    expect(ask("Please choose one", "radio", ["U.S. Citizen", "Permanent Resident", "Other"])).toBe("LEGAL_STATUS");
  });
});
