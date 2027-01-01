import { describe, expect, it } from "vitest";
import { accountSystem, excludedAccountWords, isSiteAccountHost, SITE_ACCOUNT_MESSAGES } from "./site-account";

describe("which sites ApplyOS may make an account on", () => {
  it.each([
    ["https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1", "oracle", "eeho.fa.us2.oraclecloud.com"],
    ["https://careers-acme.icims.com/jobs/12/login", "icims", "careers-acme.icims.com"],
    ["https://careers.acme.com/register", "generic", "careers.acme.com"],
  ])("%s", (url, system, host) => {
    expect(accountSystem(url)).toEqual({ system, host });
    expect(isSiteAccountHost(system as "generic", host)).toBe(true);
  });

  it.each([
    "https://www.amazon.jobs/en/account", "https://www.amazon.com/ap/signin", "https://account.amazon.jobs/x", "https://www.amazon.co.uk/x",
    "https://www.linkedin.com/login", "https://secure.indeed.com/auth", "https://wellfound.com/login", "https://www.workatastartup.com/x",
    "https://myjobs.adp.com/acme/cx", "https://workforcenow.adp.com/x",
    "https://accounts.google.com/signin", "https://careers.google.com/x", "https://login.microsoftonline.com/x", "https://careers.microsoft.com/x",
    "https://jobs.apple.com/x", "https://acme.okta.com/login", "https://acme.auth0.com/u/login", "https://acme.b2clogin.com/x", "https://api.id.me/x",
    "https://secure.login.gov/x", "https://www.usajobs.gov/x", "https://jobs.army.mil/x", "https://jobs.service.gov.uk/x",
    "https://careers.wellsfargo.com/x", "https://careers.chase.com/x", "https://www.first.bank/careers",
    "https://login.icims.com/u/login", "https://sso.acme.com/x", "https://auth.acme.com/x",
    "https://acme.wd1.myworkdayjobs.com/x", "https://acme.taleo.net/x", "https://career4.successfactors.com/x",
    "https://job-boards.greenhouse.io/acme", "https://acme.herokuapp.com/register",
    "https://acme.fa.us2.oraclecloud.com/fscmUI/faces/AtkHomePageWelcome",
    "http://careers.acme.com/register", "https://careers.acme.com:8443/register", "https://user@careers.acme.com/", "https://10.0.0.1/x",
    "https://localhost/x", "not a url",
  ])("never %s", (url) => {
    expect(accountSystem(url)).toBeNull();
  });

  it("a stored host is checked again against its system", () => {
    expect(isSiteAccountHost("generic", "careers.amazon.com")).toBe(false);
    expect(isSiteAccountHost("icims", "careers.acme.com")).toBe(false);
    expect(isSiteAccountHost("oracle", "acme.icims.com")).toBe(false);
    expect(isSiteAccountHost("generic", "careers.acme.com/path")).toBe(false);
  });

  it("says honestly why Amazon and ADP stay the user's", () => {
    expect(excludedAccountWords("https://www.amazon.jobs/en/account")).toBe(SITE_ACCOUNT_MESSAGES.amazon);
    expect(excludedAccountWords("https://myjobs.adp.com/x")).toBe(SITE_ACCOUNT_MESSAGES.adp);
    expect(excludedAccountWords("https://careers.acme.com/x")).toBeNull();
  });
});
