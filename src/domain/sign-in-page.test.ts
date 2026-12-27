import { describe, expect, it } from "vitest";
import { isIdentifierSignIn, isSignInHost, signInMessage, type SignInFacts } from "./sign-in-page";

const APP = "https://careers.example.com/job/1/apply";
const button = (text: string) => ({ text, role: "button", region: "main" });
const link = (text: string, region = "main") => ({ text, role: "link", region });
const page = (label: string, over: Partial<SignInFacts> = {}, kind = "text"): SignInFacts => ({
  url: APP, fields: [{ label, kind }], controls: [button("Continue")], ...over,
});

describe("identifier-first sign-in", () => {
  it.each<[string, SignInFacts]>([
    ["IBMid with remember me", { url: "https://login.ibm.com/authsvc/mtfim/sps/authsvc", headings: ["Log in to IBM"], controls: [button("Continue"), link("Forgot IBMid?"), link("Create an IBMid")], fields: [{ label: "IBMid", kind: "text" }, { label: "Remember me", kind: "checkbox" }] }],
    ["IBMid, heading only", page("IBMid *", { headings: ["Log in to IBM"] })],
    ["Google", page("Email or phone", { url: "https://accounts.google.com/v3/signin/identifier" })],
    ["Microsoft", page("Email, phone, or Skype", { headings: ["Sign in"], controls: [button("Next")] })],
    ["Okta", page("Username", { url: "https://acme.okta.com/", controls: [button("Next")] })],
    ["brand ID by path", page("Acme ID", { url: "https://careers.example.com/auth/login" })],
    ["title", page("Email address", { title: "Sign in | Acme" }, "email")],
    ["help link", page("User ID", { controls: [button("Continue"), link("Forgot user ID?")] })],
    ["no account", page("Email", { controls: [button("Continue"), link("Don\u2019t have an account?")] }, "email")],
    ["keep me signed in", { ...page("Email", { headings: ["Sign in"] }, "email"), fields: [{ label: "Email", kind: "email" }, { label: "Keep me signed in", kind: "checkbox" }] }],
  ])("matches: %s", (_, facts) => {
    expect(isIdentifierSignIn(facts)).toBe(true);
  });

  it.each<[string, SignInFacts]>([
    ["an application's email step", page("Email", { headings: ["Enter your email to start your application"] }, "email")],
    ["that step offering an account", page("Email", { headings: ["Start your application"], controls: [button("Continue"), link("Create an account")] }, "email")],
    ["a header Sign in link", page("Email", { controls: [button("Next"), link("Sign in"), link("Sign In", "chrome")] }, "email")],
    ["newsletter", page("Email", { headings: ["Subscribe to our newsletter"], controls: [button("Subscribe"), link("Create an account")] }, "email")],
    ["job alerts", page("Email", { headings: ["Sign in", "Get job alerts"] }, "email")],
    ["emailed code", page("Verification code", { url: "https://login.example.com/verify", headings: ["Sign in"] })],
    ["more real questions", { ...page("Email", { headings: ["Sign in"] }, "email"), fields: [{ label: "Email", kind: "email" }, { label: "First name", kind: "text" }] }],
    ["resume first", { ...page("Email", { url: "https://careers.example.com/auth/apply" }, "email"), fields: [{ label: "Resume", kind: "file" }, { label: "Email", kind: "email" }] }],
    ["another question on a sign-in path", page("Which shift can you cover?", { url: "https://careers.example.com/sso/apply" })],
    ["a tick that is not remember me", { ...page("Email", { headings: ["Sign in"] }, "email"), fields: [{ label: "Email", kind: "email" }, { label: "I agree to the terms", kind: "checkbox" }] }],
  ])("does not match: %s", (_, facts) => {
    expect(isIdentifierSignIn(facts)).toBe(false);
  });

  it("knows sign-in hosts", () => {
    for (const url of ["https://login.ibm.com/x", "https://sso.acme.com", "https://acme.okta.com", "https://accounts.google.com"]) expect(isSignInHost(url)).toBe(true);
    for (const url of ["https://careers.ibm.com/login", "https://auth.com/jobs", "https://acme.wd5.myworkdayjobs.com/x", "http://fixtures/apply"]) expect(isSignInHost(url)).toBe(false);
  });

  it("names the company and host, never the path", () => {
    expect(signInMessage("https://login.ibm.com/authsvc?token=secret")).toBe("IBM needs you to sign in (login.ibm.com). Sign in yourself, then press I'm done, resume.");
    expect(signInMessage("https://initech.okta.com/x")).toMatch(/^Initech needs/);
  });
});
