import { describe, expect, it } from "vitest";
import { resetLink, resetMailText } from "./reset-link";

describe("reset link", () => {
  it("keeps the token out of what a browser sends to the server", () => {
    const url = new URL(resetLink("http://applyos.example:3000", "abcDEF123"));
    expect(url.origin + url.pathname).toBe("http://applyos.example:3000/reset-password");
    expect(url.search).toBe("");
    expect(url.hash).toBe("#abcDEF123");
  });

  it("says how long it works and what to do if it wasn't you", () => {
    const text = resetMailText("http://x/reset-password#t");
    expect(text).toContain("works once, for 30 minutes:\nhttp://x/reset-password#t");
    expect(text).toMatch(/ignore this email/);
  });
});
