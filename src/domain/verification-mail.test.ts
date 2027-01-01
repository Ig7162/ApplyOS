import { describe, expect, it } from "vitest";
import {
  accountMailSubject, authPassed, CODE_BUTTON_RE, linkExpired, RESEND_VERIFICATION_RE, codePageRefusal, emailedCodePage, extractCode, extractLink, gmailQuery, htmlToText, judgeMail, mailSite, readMail, siteRefusal, registrableDomain, senderAllowed,
  type MailBody, type MailHead,
} from "./verification-mail";

const WD = mailSite("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/1", "Acme Inc")!;
const ORACLE = mailSite("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1", "Globex")!;
const GH = mailSite("https://job-boards.greenhouse.io/acme/jobs/1", "Acme")!;
const OWN = mailSite("https://careers.initech.com/apply/1", "Initech")!;

const auth = (domain: string, extra = "") => `mx.google.com; dkim=pass header.i=@${domain} header.s=s1; spf=pass smtp.mailfrom=x@${domain}${extra}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`;
const head = (over: Partial<MailHead> & { from?: string } = {}): MailHead => {
  const from = over.from ?? "acme@myworkday.com";
  return { uid: 1, date: new Date(), fromName: "Acme Workday", fromAddress: from, fromCount: 1, subject: "Verify your candidate account", authResults: auth(from.split("@")[1]!), ...over };
};
const text = (t: string): MailBody => ({ text: t, html: "" });
const html = (h: string): MailBody => ({ text: "", html: h });
const link = "https://acme.wd5.myworkdayjobs.com/Careers/activate/abc123";
const verifyText = text(`Acme: verify your email for your job application: ${link}`);

describe("the run's site", () => {
  it("knows job systems, their tenant and a company's own domain", () => {
    expect(WD).toMatchObject({ ats: "Workday", names: { company: "acme", tenant: "acme" }, linkHosts: ["acme.wd5.myworkdayjobs.com"] });
    expect(OWN).toMatchObject({ ats: null, senders: ["initech.com"], linkDomain: "initech.com" });
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("someone.github.io")).toBe("someone.github.io");
  });
  it("never looks for http, IP, Google or bank pages, or a shared system naming nobody", () => {
    for (const url of ["http://careers.initech.com/", "https://10.0.0.1/x", "https://careers.google.com/x", "https://jobs.chase.com/x", "nonsense"]) {
      expect(mailSite(url, "X Corp")).toBeNull();
    }
    expect(mailSite("https://jobs.lever.co/", null)).toBeNull();
  });
  it("asks Gmail only for the site's senders", () => {
    expect(gmailQuery(ORACLE, 1_700_000_000_500)).toBe("after:1700000000 from:(oraclecloud.com OR oracle.com)");
  });
});

describe("the sender", () => {
  it("needs Gmail's own pass, aligned with From", () => {
    expect(authPassed(auth("myworkday.com"), "myworkday.com")).toBe(true);
    expect(authPassed(null, "myworkday.com")).toBe(false);
    expect(authPassed(auth("myworkday.com").replace("mx.google.com", "mx.evil.test"), "myworkday.com")).toBe(false);
    expect(authPassed(auth("evil.test"), "myworkday.com")).toBe(false);
    expect(authPassed("mx.google.com; dkim=fail header.i=@myworkday.com; dmarc=fail header.from=myworkday.com", "myworkday.com")).toBe(false);
  });
  it("is not fooled by text the sender chose", () => {
    expect(authPassed('mx.google.com; spf=pass smtp.mailfrom="x; dmarc=pass header.from=myworkday.com"@evil.test', "myworkday.com")).toBe(false);
    expect(authPassed("mx.google.com; spf=pass (x; dmarc=pass header.from=myworkday.com) smtp.mailfrom=a@evil.test", "myworkday.com")).toBe(false);
  });
  it("refuses lookalikes, free mail, other systems and two From addresses", () => {
    for (const from of ["a@myworkday.com.evil.test", "a@rnyworkday.com", "a@notmyworkday.com", "workday@gmail.com", "a@greenhouse.io"]) {
      expect(senderAllowed(head({ from }), WD)).toBe(false);
    }
    expect(senderAllowed(head({ fromCount: 2 }), WD)).toBe(false);
    expect(senderAllowed(head(), WD)).toBe(true);
  });
});

describe("what a message may give", () => {
  it("takes a link from plain and HTML-only mail", () => {
    expect(readMail(head(), verifyText, WD, "LINK_OR_CODE")).toEqual({ kind: "FOUND", secret: { kind: "LINK", value: link } });
    expect(readMail(head(), html(`<p>Acme</p><a href="${link}">Verify email</a>`), WD, "LINK_OR_CODE")).toMatchObject({ kind: "FOUND" });
    expect(htmlToText("<style>.a{}</style><p>Your code is <b>123456</b></p>")).toContain("Your code is 123456");
  });
  it("takes a code from HTML-only mail", () => {
    const m = head({ from: "no-reply@oracle.com", subject: "Confirm your identity" });
    expect(readMail(m, html("<p>Globex</p><p>Your verification code is</p><h2>482913</h2>"), ORACLE, "CODE")).toEqual({ kind: "FOUND", secret: { kind: "CODE", value: "482913" } });
  });
  it("needs the employer's name on a shared system", () => {
    const m = head({ fromName: "Umbrella Recruiting", from: "umbrella@myworkday.com" });
    expect(readMail(m, text("Verify your email: https://umbrella.wd5.myworkdayjobs.com/activate/1"), WD, "LINK_OR_CODE")).toEqual({ kind: "NONE" });
  });
  it("leaves two codes and two links to the user", () => {
    expect(extractCode("Your verification code is 111111. Your old code: 222222")).toEqual({ kind: "AMBIGUOUS" });
    expect(extractCode("Your verification code is 111111", "Verification code: 111111")).toEqual({ kind: "CODE", code: "111111" });
    expect(extractLink(text(`${link} ${link}9`), WD)).toEqual({ kind: "AMBIGUOUS" });
  });
  it("finds no code away from code wording or in numbers naming something else", () => {
    expect(extractCode("Order 123456 shipped")).toEqual({ kind: "NONE" });
    expect(extractCode("Enter the code for requisition 445566")).toEqual({ kind: "NONE" });
    expect(extractCode("Your one-time passcode: AB12CD")).toEqual({ kind: "CODE", code: "AB12CD" });
  });
  it.each([
    ["a password reset", "Reset your password", "Acme: your verification code is 123456"],
    ["a sign-in alert", "Security alert", "Acme: new sign-in. Your verification code is 123456"],
    ["an interview", "Interview with Acme", "Acme: your verification code is 123456"],
    ["a human check", "Acme code", "Enter the verification code 123456 to prove you are not a robot"],
    ["an anti-bot check", "Acme code", "To block automated applications, your security code is 123456"],
  ])("never acts on %s", (_name, subject, body) => {
    expect(readMail(head({ subject }), text(body), WD, "LINK_OR_CODE")).toEqual({ kind: "NONE" });
  });
  it("leaves Greenhouse's security code to the user", () => {
    const m = head({ from: "no-reply@greenhouse.io", subject: "Security code for Acme" });
    expect(readMail(m, text("Your security code is 12AB34CD"), GH, "CODE")).toEqual({ kind: "NONE" });
  });
  it("needs hiring wording from a company's own domain", () => {
    const m = head({ from: "shop@initech.com", subject: "Your code", fromName: "Initech Store" });
    expect(readMail(m, text("Your verification code is 123456"), OWN, "CODE")).toEqual({ kind: "NONE" });
    expect(readMail(m, text("Your job application verification code is 123456"), OWN, "CODE")).toMatchObject({ kind: "FOUND" });
  });
  it.each([
    ["a tracking link", "https://click.tracker.test/verify?u=1"],
    ["a shortener", "https://bit.ly/verify123"],
    ["another tenant", "https://evil.wd5.myworkdayjobs.com/activate/1"],
    ["a lookalike host", "https://acme.wd5.myworkdayjobs.com.evil.test/activate/1"],
    ["a redirect away", "https://acme.wd5.myworkdayjobs.com/verify?next=https%3A%2F%2Fevil.test%2F"],
    ["plain http", "http://acme.wd5.myworkdayjobs.com/activate/1"],
    ["a password link", "https://acme.wd5.myworkdayjobs.com/passwordReset/confirm/1"],
    ["an unsubscribe link", "https://acme.wd5.myworkdayjobs.com/unsubscribe/confirm"],
    ["a port", "https://acme.wd5.myworkdayjobs.com:8443/activate/1"],
  ])("never opens %s", (_name, url) => {
    expect(extractLink(text(url), WD)).toEqual({ kind: "NONE" });
  });
});

describe("the page", () => {
  it("must say the code was emailed, not texted, and not be a human check", () => {
    expect(emailedCodePage("We sent a code to your email.")).toBe(true);
    expect(emailedCodePage("We texted a code to your phone. Email us for help.")).toBe(false);
    expect(emailedCodePage("Enter the code from your authenticator app or email")).toBe(false);
    expect(emailedCodePage("We emailed a security code to confirm you are a human.")).toBe(false);
    expect(emailedCodePage("Enter your code")).toBe(false);
  });
  const NOTICE = "This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.";
  const EMAILED = "We sent a code to your email.";

  it.each([
    ["on its own line", `${EMAILED}\n${NOTICE}`],
    ["after a sentence", `${EMAILED} ${NOTICE}`],
    ["wrapped by its links", `${EMAILED}\nThis site is protected by reCAPTCHA and the Google\nPrivacy Policy\n and \nTerms of Service\n apply.`],
    ["without the period", `${EMAILED}\n${NOTICE.slice(0, -1)}\nHelp`],
    ["for a page, Enterprise", `${EMAILED}\nThis page is protected by reCAPTCHA Enterprise and the Google Privacy Policy and Terms of Service apply.`],
    ["for a form, Google's", `${EMAILED}\nThis form is protected by reCAPTCHA and Google\u2019s Privacy Policy and Terms of Service apply.`],
  ])("ignores the standard reCAPTCHA notice %s", (_name, page) => {
    expect(codePageRefusal(page)).toBeNull();
  });

  it.each([
    "Complete the CAPTCHA to continue.",
    "I'm not a robot",
    "Verify you are human.",
    "This code helps us prove you're a real person.",
    "reCAPTCHA",
  ])("keeps a real check beside the notice the user's: %s", (check) => {
    expect(codePageRefusal(`${EMAILED}\n${check}\n${NOTICE}`)).toBe("human_check");
    expect(codePageRefusal(`${EMAILED} ${NOTICE} ${check}`)).toBe("human_check");
  });

  it.each([
    "This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply to all robots.",
    "This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply, so solve it first.",
    "Because this site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.",
    "Solve this: this site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.",
    "This site is protected by reCAPTCHA. Enter the code to continue.",
    "This site is protected by a CAPTCHA and the Google Privacy Policy and Terms of Service apply.",
  ])("counts a lookalike of the notice: %s", (line) => {
    expect(codePageRefusal(`${EMAILED}\n${line}`)).toBe("human_check");
  });

  it("still needs the code to be emailed when only the notice is there", () => {
    expect(codePageRefusal(`Enter your code\n${NOTICE}`)).toBe("no_email_wording");
  });

  it("presses no submit wording after a code", () => {
    for (const t of ["Submit", "Submit application", "Apply", "Finish", "Confirm and submit", "Verify and submit"]) expect(CODE_BUTTON_RE.test(t)).toBe(false);
    for (const t of ["Verify", "Next", "Continue", "Confirm code"]) expect(CODE_BUTTON_RE.test(t)).toBe(true);
  });
});

describe("why the inbox is not used", () => {
  it("names the reason for a page never looked at", () => {
    expect(siteRefusal("https://eeho.fa.us2.oraclecloud.com/x", "GE")).toBe("no_employer_name");
    expect(siteRefusal("https://careers.google.com/x", "X Corp")).toBe("never_site");
    expect(siteRefusal("http://careers.initech.com/x", "Initech")).toBe("bad_address");
    expect(siteRefusal("https://careers.initech.com/x", "Initech")).toBeNull();
  });
  it("names the reason a message gave nothing", () => {
    expect(judgeMail(head({ authResults: null }), verifyText, WD, "CODE")).toBe("sender");
    expect(judgeMail(head({ fromName: "x", from: "x@myworkday.com" }), text("Your verification code is 123456"), WD, "CODE")).toBe("employer_not_named");
    expect(judgeMail(head(), text("Acme: your code is 123456. Forgot your password? Reset your password."), WD, "CODE")).toBe("never_rule");
    expect(judgeMail(head(), text("Acme: welcome"), WD, "CODE")).toBe("no_secret");
  });
});

describe("looking back for an account's verification", () => {
  const judge = (subject: string, body: string) => judgeMail(head({ subject }), text(body), WD, "LINK_OR_CODE", true);
  it("takes only a link from a message about verifying an account", () => {
    expect(judge("Verify your candidate account", `Acme: verify your email: ${link}`)).toEqual({ kind: "FOUND", secret: { kind: "LINK", value: link } });
    expect(judge("Your application", `Acme: confirm your application: https://acme.wd5.myworkdayjobs.com/Careers/confirm/1`)).toBe("not_account_verification");
    expect(judge("Verify your account", "Acme: your verification code is 123456")).toBe("no_secret");
  });
  it("keeps every other rule", () => {
    expect(judge("Reset your password", `Acme verify your account ${link}`)).toBe("never_rule");
    expect(judgeMail(head({ subject: "Verify your account", fromName: "Umbrella", from: "umbrella@myworkday.com" }), text("Umbrella: verify your account https://umbrella.wd5.myworkdayjobs.com/activate/1"), WD, "LINK_OR_CODE", true)).toBe("employer_not_named");
    expect(judgeMail(head({ from: "a@evil.test" }), verifyText, WD, "LINK_OR_CODE", true)).toBe("sender");
  });
  it("opens bodies only for subjects about an account", () => {
    expect(accountMailSubject("Verify your candidate account")).toBe(true);
    expect(accountMailSubject("Please activate your account")).toBe(true);
    expect(accountMailSubject("New jobs for you")).toBe(false);
  });
  it("knows an expired link's page", () => {
    expect(linkExpired("This verification link has expired.")).toBe(true);
    expect(linkExpired("The link is invalid or no longer valid")).toBe(true);
    expect(linkExpired("Your email is verified. Sign in.")).toBe(false);
    expect(linkExpired("If your link has expired, request a new one.")).toBe(false);
  });
  it("presses only an exact resend wording", () => {
    for (const ok of ["resend account verification", "resend verification email", "resend verification", "resend email verification", "resend account verification email"]) {
      expect(RESEND_VERIFICATION_RE.test(ok), ok).toBe(true);
    }
    for (const no of ["resend", "resend code", "resend email", "resend password", "send verification text", "resend verification code"]) {
      expect(RESEND_VERIFICATION_RE.test(no), no).toBe(false);
    }
  });
});
