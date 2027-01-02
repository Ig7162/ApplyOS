import { describe, expect, it } from "vitest";
import { isAllowedPushEndpoint, pushSubscriptionSchema } from "./push-subscription";
import { isAppPath, jobAlertMessage, needsYouMessage, preparedMessage, readyMessage, submittedMessage, testMessage, uncheckedMessage } from "./push-messages";

const keys = { p256dh: "B".repeat(87), auth: "a".repeat(22) };

describe("push subscriptions", () => {
  it.each([
    "https://web.push.apple.com/QGdc",
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ])("accepts %s", (endpoint) => expect(pushSubscriptionSchema.safeParse({ endpoint, keys }).success).toBe(true));

  it.each([
    "http://web.push.apple.com/x",
    "https://web.push.apple.com.evil.example/x",
    "https://evil.example/web.push.apple.com",
    "https://web.push.apple.com@evil.example/x",
    "https://user:pw@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://notify.windows.com/x",
    "https://evilnotify.windows.com/x",
    "https://evil.example\\@fcm.googleapis.com/x",
    "https://127.0.0.1/x",
    "https://169.254.169.254/latest",
    "not a url",
  ])("rejects %s", (endpoint) => expect(isAllowedPushEndpoint(endpoint)).toBe(false));

  it("rejects missing or odd keys", () => {
    const endpoint = "https://web.push.apple.com/x";
    expect(pushSubscriptionSchema.safeParse({ endpoint, keys: { ...keys, auth: "x y" } }).success).toBe(false);
    expect(pushSubscriptionSchema.safeParse({ endpoint }).success).toBe(false);
  });
});

describe("push messages", () => {
  // Callers may pass whole rows; nothing but company, role/title, counts and a path may come out.
  const personal = { email: "me@example.com", phone: "555-0100", jobUrl: "https://jobs.example/secret", value: "my answer" };
  const app = { applicationId: "0b7c0000-0000-4000-8000-000000000000", company: "Acme", role: "Engineer", ...personal };

  it("carries no personal fields", () => {
    const all = [
      needsYouMessage(app),
      submittedMessage(app),
      preparedMessage(3),
      jobAlertMessage([{ title: "Engineer", company: "Acme", ...personal }, { title: "Dev", company: "B" }]),
      testMessage(),
    ];
    for (const m of all) {
      expect(Object.keys(m).filter((k) => k !== "urgent" && k !== "test").sort()).toEqual(["body", "title", "url"]);
      expect(isAppPath(m.url)).toBe(true);
      for (const secret of Object.values(personal)) expect(JSON.stringify(m)).not.toContain(secret);
    }
  });

  it("words the alerts and keeps names short and on one line", () => {
    expect(needsYouMessage(app)).toEqual({ title: "Acme needs you", body: "Engineer", url: `/applications/${app.applicationId}/live` });
    expect(submittedMessage(app).title).toBe("Submitted to Acme");
    expect(preparedMessage(1).body).toBe("1 application waiting for you");
    expect(preparedMessage(2)).toMatchObject({ body: "2 applications waiting for you", url: "/review" });
    const long = needsYouMessage({ ...app, company: `A\n${"c".repeat(200)}` });
    expect(long.title).not.toContain("\n");
    expect(long.title.length).toBeLessThan(100);
  });

  it("only accepts paths inside the app", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "review", "/a b"]) expect(isAppPath(bad)).toBe(false);
  });
});

describe("readyMessage", () => {
  const ref = { applicationId: "a1", company: "Acme", role: "Engineer" };
  it("links to the ready page with company and role only, urgent only when asked", () => {
    expect(readyMessage(ref, false)).toEqual({ title: "Acme is ready — tap to review", body: "Engineer", url: "/applications/a1/ready" });
    expect(readyMessage(ref, true)).toEqual({ ...readyMessage(ref, false), urgent: true });
    expect(isAppPath(readyMessage(ref, true).url)).toBe(true);
  });
});

describe("uncheckedMessage", () => {
  it("never says ready", () => {
    const m = uncheckedMessage({ applicationId: "a1", company: "Acme", role: "Engineer" });
    expect(`${m.title} ${m.body}`).not.toMatch(/ready/i);
    expect(m.url).toBe("/applications/a1/ready");
  });
});
