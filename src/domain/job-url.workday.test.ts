import { describe, expect, it } from "vitest";
import { normalizeJobUrl } from "./job-url";

describe("normalizeJobUrl: Workday", () => {
  const url = "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote-US/Software-Engineer_R-1234";
  it("detects Workday and keeps the case-sensitive path", () => {
    expect(normalizeJobUrl(url)).toMatchObject({ ok: true, ats: "workday", normalized: url.replace("https://", "") });
  });
  it("keeps the requisition parameters Workday uses for filtering", () => {
    const r = normalizeJobUrl(`${url}?jobFamilyGroup=abc&source=LinkedIn`);
    expect(r).toMatchObject({ ok: true, normalized: `${url.replace("https://", "")}?jobFamilyGroup=abc` });
  });
});
