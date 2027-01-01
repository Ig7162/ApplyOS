import { describe, expect, it } from "vitest";
import { PROVIDER_BASE_URLS } from "@/worker/ai/providers";
import { aiCompanies, NEVER_SENT_TO_AI, otherRecipients, storedItems, type DataCounts } from "./your-data";

const none: DataCounts = { savedAnswers: 0, applications: 0, documents: 0, contacts: 0, workdayAccounts: 0, sentRecords: 0, mailConnected: false };
const off = { groq: false, gemini: false, openrouter: false, anthropic: false, ownModel: false };
const find = (counts: DataCounts, what: string) => storedItems(counts).find((i) => i.what === what);

describe("your data", () => {
  it("counts in plain words", () => {
    expect(find(none, "People you added and messages to them")?.detail).toBe("No people yet.");
    expect(find({ ...none, contacts: 1 }, "People you added and messages to them")?.detail).toBe("1 person.");
    expect(find({ ...none, documents: 3 }, "Resumes and cover letters")?.detail).toBe("3 files.");
    expect(find({ ...none, mailConnected: true }, "Gmail app password")?.detail).toBe("Connected.");
  });

  it("says encrypted only for what is", () => {
    expect(storedItems(none).filter((i) => i.encrypted).map((i) => i.what)).toEqual([
      "What you sent to each company", "What was filled on each form", "Gender, race, veteran and disability answers", "Street address and other private setup answers",
      "Job-site passwords", "Gmail app password",
    ]);
  });

  it("names only the AI services that are set up", () => {
    expect(aiCompanies(off)).toEqual([]);
    expect(aiCompanies({ ...off, groq: true, gemini: true }).map((c) => c.name)).toEqual(["Groq", "Google Gemini"]);
    expect(NEVER_SENT_TO_AI).toMatch(/password/);
  });

  it("knows every outside AI host the filler may use", () => {
    // A new one must be added to aiCompanies too, or the page would leave it out.
    expect(Object.keys(PROVIDER_BASE_URLS).sort()).toEqual(["gemini", "gemini-lite", "groq", "openrouter"]);
  });

  it("says what TheirStack is sent", () => {
    const line = otherRecipients({ fieldPictures: false, jobReader: false, mailConnected: false, resetMail: false }).find((r) => r.to.startsWith("TheirStack"));
    expect(line?.what).toContain("job titles");
    expect(line?.what).toContain("Not your name");
  });

  it("lists the other places only when they are used", () => {
    const names = (set: Parameters<typeof otherRecipients>[0]) => otherRecipients(set).map((r) => r.to);
    expect(names({ fieldPictures: false, jobReader: false, mailConnected: false, resetMail: false })).not.toContain("Gmail");
    expect(names({ fieldPictures: true, jobReader: true, mailConnected: true, resetMail: true })).toEqual(expect.arrayContaining(["Google", "Jina Reader", "Gmail", "The Gmail account of this server's owner", "The job's site"]));
  });
});
