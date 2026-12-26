import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Badge, badgeVariantFor } from "./badge";

describe("badgeVariantFor", () => {
  it.each([
    ["UNKNOWN_FIELD", "needs-you"],
    ["LOGIN_REQUIRED", "needs-you"],
    ["FINAL_REVIEW", "needs-you"],
    ["APPROVED", "verified"],
    ["RUNNING", "active"],
    ["SUBMITTED", "submitted"],
    ["FAILED", "failed"],
    ["PREPARED", "prepared"],
  ] as const)("%s is %s", (status, variant) => expect(badgeVariantFor(status)).toBe(variant));

  it("renders its words, so colour is not the only signal", () => {
    expect(renderToStaticMarkup(createElement(Badge, { variant: "failed" } as Parameters<typeof Badge>[0], "Failed"))).toContain(">Failed</span>");
  });
});
