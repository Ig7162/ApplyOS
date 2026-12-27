import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { LINKEDIN_NOTE_MAX } from "./outreach-generation";
import { buildReferralMessages, EMAIL_MAX_WORDS, parseReferralReply, templateReferralAsk, type TemplateInput } from "./referral-draft";

const base: TemplateInput = {
  channel: "LINKEDIN", contactFirstName: "Ana", company: "Acme", role: "Software Engineer", senderName: "Sam Doe", relationship: "other", uncwAlum: false,
};

describe("templateReferralAsk", () => {
  it("stays within the limits even with very long values, with no placeholders", () => {
    const long = "[Very] long ".repeat(40);
    for (const channel of ["LINKEDIN", "EMAIL"] as const) {
      const d = templateReferralAsk({ ...base, channel, contactFirstName: long, company: long, role: long, senderName: long, relationship: "coworker" });
      expect(d.message).not.toMatch(/[[\]{}<>]/);
      if (channel === "LINKEDIN") expect(d.message.length).toBeLessThanOrEqual(LINKEDIN_NOTE_MAX);
      else expect(d.message.split(/\s+/).length).toBeLessThanOrEqual(EMAIL_MAX_WORDS);
    }
  });

  it("mentions the shared tie", () => {
    expect(templateReferralAsk({ ...base, uncwAlum: true }).message).toContain("UNCW");
    expect(templateReferralAsk(base).message).not.toContain("UNCW");
  });
});

const resume: ResumeData = {
  schemaVersion: 1,
  basics: {
    fullName: "Sam Doe", email: "sam@example.com", phone: "910-555-0100", location: { city: "Wilmington", country: "US" },
    links: [{ label: "gh", url: "https://github.com/samdoe" }],
  },
  work: [], education: [], skills: [], certifications: [], projects: [],
};

describe("buildReferralMessages", () => {
  it("sends only the contact's first name and title, and no contact details", () => {
    const sent = buildReferralMessages({ channel: "EMAIL", contact: { firstName: "Ana", title: "Engineer ana@example.com" }, company: "Acme", role: "SWE", resume })
      .map((m) => m.content)
      .join("\n");
    expect(sent).toContain('"contact":{"firstName":"Ana","title":"Engineer [removed]"}');
    for (const secret of ["sam@example.com", "555-0100", "ana@example.com", "github.com"]) expect(sent).not.toContain(secret);
  });
});

describe("parseReferralReply", () => {
  const ok = "Hi Ana, I am applying for the SWE role at Acme. Would you be open to referring me?";
  it("accepts a clean reply, fenced or not", () => {
    expect(parseReferralReply("LINKEDIN", `\`\`\`json\n${JSON.stringify({ message: ok })}\n\`\`\``)).toEqual({ subject: null, message: ok });
  });

  it.each([
    ["placeholder", "LINKEDIN", { message: "Hi [Name], would you refer me for this role?" }],
    ["too long note", "LINKEDIN", { message: "word ".repeat(70) }],
    ["too many words", "EMAIL", { subject: "Referral", message: "word ".repeat(EMAIL_MAX_WORDS + 1) }],
    ["link", "LINKEDIN", { message: `${ok} https://x.example` }],
    ["email address", "LINKEDIN", { message: `${ok} a@b.com` }],
    ["no subject", "EMAIL", { message: ok }],
  ] as const)("rejects a %s", (_name, channel, reply) => {
    expect(parseReferralReply(channel, JSON.stringify(reply))).toBeNull();
  });

  it("rejects non-JSON", () => expect(parseReferralReply("LINKEDIN", "sure!")).toBeNull());
});
