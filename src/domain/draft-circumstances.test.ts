import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { draftEvidence, unsupportedClaim } from "./draft-claims";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Initech", title: "Software Intern", startDate: "2026-05", endDate: "2026-08", highlights: ["Built a React dashboard backed by Supabase", "Wrote unit tests for the billing service"] }],
  education: [{ institution: "UNC Wilmington", degree: "Bachelor of Science", field: "Computer Science", endDate: "2027-05" }],
  projects: [{ name: "Campus Map", highlights: ["Built a map app with Supabase and TypeScript"] }],
});
const now = new Date("2026-12-27T12:00:00Z");
const job = { company: "Acme", title: "Software Engineer" };
const evidence = draftEvidence(resume, undefined, [], now);
const judge = (text: string) => unsupportedClaim(text, evidence, job);

describe("claims about circumstances", () => {
  it("are refused when the candidate's data does not show them", () => {
    for (const text of [
      "I collaborated with a distributed team on a Supabase backend.",
      "At school I learned to align work across time zones.",
      "I have written documentation for hand-offs.",
      "I have experience building safety-critical systems.",
      "My background in safety-critical systems prepared me for this.",
      "I built Supabase features, collaborated with a distributed team, and I'm excited to do it again.",
      "I led a team of developers.",
      "I mentored new interns while there.",
      "My project ran at large scale.",
      "I worked closely with many stakeholders.",
      "I was on call for production.",
      "I have contributed to open-source projects.",
    ]) expect(judge(text), text).toBe("UNSUPPORTED_CIRCUMSTANCE");
  });

  it("leaves wishes, statements about the company and honest drafts alone", () => {
    for (const text of [
      "I want to work on safety-critical systems.",
      "I'm excited to collaborate with a distributed team across time zones.",
      "I would love to mentor other engineers one day.",
      "Your team works across time zones and builds mission-critical tools.",
      "The role involves being on call.",
      "I built a React dashboard backed by Supabase and wrote unit tests for the billing service.",
      "Acme's large-scale platform is what draws me to this role.",
      "I am pursuing a BS in Computer Science, expected May 2027.",
      "I will graduate with a Bachelor of Science in May.",
      "As a Computer Science student, I built a campus map app.",
    ]) expect(judge(text), text).toBeNull();
  });

  it("never says what the candidate has not done, or that they were on-site, in person or alone", () => {
    for (const text of [
      "I have not worked in a remote or async setting before.",
      "I haven't deployed anything to production.",
      "I've never led a project.",
      "I have no prior experience with mentoring.",
      "I lack professional experience in that area.",
      "I don't have direct experience in that area, but I built a React dashboard at Initech.",
      "My experience has been in on-site internship roles where communication was in person.",
      "I worked alone on the billing tests.",
    ]) expect(judge(text), text).toBe("UNSUPPORTED_CIRCUMSTANCE");
    for (const text of ["I have never been more excited about a role.", "I have not only built a React dashboard but also tested it.", "I am happy to work in person at your office.", "I would love to work on-site with your team."]) {
      expect(judge(text), text).toBeNull();
    }
    const onSite = draftEvidence({ ...resume, work: [{ ...resume.work[0]!, highlights: ["Worked on-site with the billing team"] }] }, undefined, [], now);
    expect(unsupportedClaim("My internship work was on-site.", onSite, job)).toBeNull();
  });

  it("allows what the data shows", () => {
    const led = draftEvidence({ ...resume, work: [{ ...resume.work[0]!, highlights: ["Led a team of 4 on a distributed, agile rewrite"] }] }, undefined, [], now);
    expect(unsupportedClaim("I led a team of engineers in an agile, distributed team.", led, job)).toBeNull();
  });

  it("never calls an unfinished degree finished", () => {
    for (const text of ["I have a Bachelor's degree in Computer Science.", "With a BS in Computer Science, I can contribute quickly.", "I hold a degree in Computer Science.", "I earned my B.S. from UNC Wilmington."]) {
      expect(judge(text), text).toBe("UNFINISHED_DEGREE");
    }
    const after = draftEvidence(resume, undefined, [], new Date("2027-07-01T00:00:00Z"));
    expect(unsupportedClaim("I have a Bachelor's degree in Computer Science.", after, job)).toBeNull();
  });
});
