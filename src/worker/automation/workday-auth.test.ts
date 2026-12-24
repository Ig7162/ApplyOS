import { describe, expect, it, vi } from "vitest";
import { mayAcceptTerms, signInToWorkday, createWorkdayAccountOnPage, type AuthForm } from "./workday-auth";
import type { PageLike } from "./types";

const HOST = "acme.wd1.myworkdayjobs.com";
const form: AuthForm = { mode: "SIGN_IN", emails: 1, submits: 1, switches: 1, foreignAction: false, boxes: [], error: false, exists: false, verify: false, captcha: false };

function page(url: string, over: Partial<AuthForm> = {}) {
  const fill = vi.fn(async () => {});
  const click = vi.fn(async () => {});
  const p = { url: () => url, evaluate: async () => ({ ...form, ...over }), locator: () => ({ fill, click, check: click }) } as unknown as PageLike;
  return { p, fill, click };
}
const wall = (p: PageLike) => ({ page: p, tenantHost: HOST, signal: new AbortController().signal, sleep: async () => {}, settle: async () => {} });
const creds = { email: "me@example.com", password: "Sentinel-Passw0rd!" };

describe("the actor", () => {
  it.each([
    "https://evil.example.com/login",
    "https://other.wd1.myworkdayjobs.com/login",
    "https://acme.wd1.myworkdayjobs.com.evil.com/login",
    "https://evil-myworkdayjobs.com/login",
    "http://acme.wd1.myworkdayjobs.com/login",
  ])("types nothing on %s", async (url) => {
    const { p, fill, click } = page(url);
    expect(await signInToWorkday(wall(p), creds)).toBe("UNAVAILABLE");
    const save = vi.fn(async () => creds);
    expect(await createWorkdayAccountOnPage(wall(p), save, {})).toBe("UNAVAILABLE");
    expect(save).not.toHaveBeenCalled();
    expect(fill).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it.each([{ submits: 2 }, { submits: 0 }, { emails: 2 }, { foreignAction: true }])("types nothing on an unexpected form %o", async (over) => {
    const { p, fill, click } = page(`https://${HOST}/login`, over);
    expect(await signInToWorkday(wall(p), creds)).toBe("UNAVAILABLE");
    expect(fill).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("never lets a Playwright message out", async () => {
    const { p, fill } = page(`https://${HOST}/login`);
    fill.mockRejectedValue(new Error(`fill("${creds.password}") failed`));
    expect(await signInToWorkday(wall(p), creds)).toBe("UNAVAILABLE");
  });
});

describe("a sign-in that navigates", () => {
  it("keeps polling while the page cannot be read", async () => {
    const { p } = page(`https://${HOST}/login`);
    let reads = 0;
    p.evaluate = (async () => {
      reads += 1;
      if (reads === 5) throw new Error("Execution context was destroyed");
      return { ...form, mode: reads > 5 ? "NONE" : "SIGN_IN" };
    }) as PageLike["evaluate"];
    expect(await signInToWorkday(wall(p), creds)).toBe("OK");
  });
});

describe("terms boxes", () => {
  const terms = "Yes, I have read and consent to the terms and conditions";
  it("are ticked only under the acknowledgment opt-in", () => {
    expect(mayAcceptTerms(terms, {})).toBe(false);
    expect(mayAcceptTerms(terms, { autoAcknowledge: true })).toBe(true);
  });
  it.each(["I agree to the terms and conditions, including binding arbitration", "I agree to the terms and conditions and to receive marketing", "I agree to the non-compete terms of use", "Subscribe me"])(
    "leaves %s to the user",
    (label) => expect(mayAcceptTerms(label, { autoAcknowledge: true })).toBe(false),
  );
});
