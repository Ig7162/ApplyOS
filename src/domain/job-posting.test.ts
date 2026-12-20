import { describe, expect, it } from "vitest";
import { cleanPostingText, isUsablePosting, jinaReaderUrl, MAX_POSTING_CHARS, postingTargetUrl } from "./job-posting";

describe("postingTargetUrl", () => {
  it("returns a clean public link: no tracking, no fragment, job ids kept", () => {
    expect(postingTargetUrl("https://boards.greenhouse.io/acme/jobs/9?gh_jid=9&utm_source=x&gh_src=y#apply")).toEqual({
      ok: true,
      target: "https://boards.greenhouse.io/acme/jobs/9?gh_jid=9",
    });
  });

  it("blocks LinkedIn and Indeed on every domain variant", () => {
    for (const url of [
      "https://www.linkedin.com/jobs/view/1",
      "https://linkedin.com/jobs/view/1",
      "https://uk.linkedin.com/jobs/view/1",
      "https://www.indeed.com/viewjob?jk=a",
      "https://uk.indeed.com/viewjob?jk=a",
      "https://www.indeed.co.uk/viewjob?jk=a",
    ]) {
      expect(postingTargetUrl(url), url).toEqual({ ok: false, reason: "BLOCKED_SITE" });
    }
  });

  it("does not block look-alikes", () => {
    expect(postingTargetUrl("https://notlinkedin.com/jobs/1").ok).toBe(true);
    expect(postingTargetUrl("https://careers.example.com/indeedish/1").ok).toBe(true);
  });

  it("rejects private hosts, credentials and non-http schemes", () => {
    for (const url of ["http://localhost/job", "http://192.168.1.5/job", "https://user:pw@example.com/job", "ftp://example.com/job", "not a url", "http://169.254.169.254/latest"]) {
      expect(postingTargetUrl(url), url).toEqual({ ok: false, reason: "INVALID" });
    }
  });
});

describe("jinaReaderUrl", () => {
  it("always uses the fixed reader host", () => {
    expect(jinaReaderUrl("https://example.com/jobs/1")).toBe("https://r.jina.ai/https://example.com/jobs/1");
    expect(new URL(jinaReaderUrl("https://evil.test/@internal.host/x")).hostname).toBe("r.jina.ai");
  });
});

describe("cleanPostingText", () => {
  it("removes control characters and tidies whitespace", () => {
    expect(cleanPostingText("Line one\r\n\r\n\r\n\r\nLine\u0000 two\u2028 three   \n")).toBe("Line one\n\nLine two three");
  });

  it("caps the length", () => {
    const out = cleanPostingText("a".repeat(MAX_POSTING_CHARS + 500));
    expect(out.length).toBeLessThan(MAX_POSTING_CHARS + 20);
    expect(out.endsWith("[truncated]")).toBe(true);
  });

  it("treats very short pages as unusable", () => {
    expect(isUsablePosting("Please sign in")).toBe(false);
    expect(isUsablePosting("x".repeat(300))).toBe(true);
  });
});
