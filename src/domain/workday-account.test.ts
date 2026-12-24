import { describe, expect, it } from "vitest";
import { isWorkdayTenantHost, workdayTenantHost } from "./workday-account";

describe("Workday tenant hosts", () => {
  it.each([
    ["https://acme.myworkdayjobs.com/en-US/careers", "acme.myworkdayjobs.com"],
    ["https://acme.wd1.myworkdayjobs.com/x", "acme.wd1.myworkdayjobs.com"],
    ["https://Acme-Co.WD105.MyWorkdayJobs.com/x?y=1", "acme-co.wd105.myworkdayjobs.com"],
  ])("accepts %s", (url, host) => expect(workdayTenantHost(url)).toBe(host));

  it.each([
    "http://acme.wd1.myworkdayjobs.com/x",
    "https://myworkdayjobs.com/x",
    "https://evil-myworkdayjobs.com/x",
    "https://acme.evil-myworkdayjobs.com/x",
    "https://myworkdayjobs.com.evil.com/x",
    "https://acme.wd1.myworkdayjobs.com.evil.com/x",
    "https://a.b.wd1.myworkdayjobs.com/x",
    "https://acme.wd1.myworkdayjobs.com./x",
    "https://acme.wd1.myworkdayjobs.com:8443/x",
    "https://user@acme.wd1.myworkdayjobs.com/x",
    "https://acme.wd1.myworkdayjobs.com@evil.com/x",
    "https://evil.com/acme.wd1.myworkdayjobs.com",
    "https://acme.myworkday.com/x",
    "about:blank",
    "not a url",
  ])("refuses %s", (url) => expect(workdayTenantHost(url)).toBeNull());

  it("checks a bare host the same way", () => {
    expect(isWorkdayTenantHost("acme.wd1.myworkdayjobs.com")).toBe(true);
    expect(isWorkdayTenantHost("acme.wd1.myworkdayjobs.com/evil")).toBe(false);
  });
});
