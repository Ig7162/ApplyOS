import { describe, expect, it } from "vitest";
import { buildBulletMessages, checkRewrite, findBullet, parseBulletReply } from "./bullet-rewrite";
import { sampleReply, samplePosting, sampleSource } from "./resume-test-data";
import { assembleTailored, parseTailorReply } from "./resume-tailor";

const source = sampleSource();
const content = assembleTailored(source, parseTailorReply(sampleReply("Reduced CI time from 20 to 8 min with Playwright", [])));
const check = (text: string, keyword?: string) => checkRewrite(content, source, samplePosting, "w0:0", text, keyword);

describe("one-bullet rewrite honesty", () => {
  it("accepts a supported rewrite", () => {
    expect(check("Automated CI checks in GitHub Actions, cutting run time from 20 to 8 min")).toMatchObject({ ok: true });
  });
  it("rejects an unsupported number or technology, and a placeholder", () => {
    for (const text of ["Cut CI time by 60% with Playwright", "Moved CI from 20 to 8 min on Kubernetes", "Cut CI time from 20 to 8 min for [X] teams"]) {
      expect(check(text)).toMatchObject({ ok: false, reason: expect.stringContaining("Discarded") });
    }
  });
  it("rejects a rewrite that loses the source number or changes nothing", () => {
    expect(checkRewrite(content, source, samplePosting, "w1:0", "Built a menu site")).toMatchObject({ ok: false, reason: expect.stringContaining("number") });
    expect(check("Reduced CI time from 20 to 8 min with Playwright").ok).toBe(false);
  });
  it("only works a keyword into a job that shows it, and requires it in the text", () => {
    expect(check("Built CI/CD checks, cutting time from 20 to 8 min", "CI/CD").ok).toBe(true);
    expect(check("Cut time from 20 to 8 min with Playwright", "CI/CD")).toMatchObject({ ok: false, reason: expect.stringContaining("did not include") });
    expect(check("Cut time from 20 to 8 min with TypeScript", "TypeScript")).toMatchObject({ ok: false, reason: expect.stringContaining("Nothing about") });
  });
  it("sends only that bullet and no contact data", () => {
    const found = findBullet(content, "w0:0")!;
    const sent = buildBulletMessages(source, found, { company: "Acme", title: "Engineer", posting: samplePosting })!.map((m) => m.content).join("\n");
    expect(sent).toContain("Playwright");
    for (const absent of ["menu site", "jane@example.com", "555-0100", "Jane Doe"]) expect(sent).not.toContain(absent);
  });
  it("reads only the expected reply shape", () => {
    expect(parseBulletReply('```json\n{"text":"- Built it"}\n```')).toBe("Built it");
    expect(parseBulletReply("Built it")).toBeNull();
    expect(parseBulletReply('{"bullets":[]}')).toBeNull();
  });
});
