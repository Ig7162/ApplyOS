import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SiteAccountPrompt } from "@/db/site-accounts";
import { CreateAndSignIn } from "./create-and-sign-in";
import { SiteAccountCard } from "./site-account-card";

vi.mock("@/app/applications/account-actions", () => ({ chooseSiteAccountAction: vi.fn(), ownSiteSignInAction: vi.fn(), createAndSignInAction: vi.fn() }));
vi.mock("@/app/profile/workday-actions", () => ({ revealWorkdayPasswordAction: vi.fn() }));

const prompt: SiteAccountPrompt = { company: "Acme", role: "Engineer", host: "careers.acme.com", system: "generic", attempt: 0, account: null, handoffId: "1" };
const card = (over: Partial<SiteAccountPrompt> = {}, props: { canCreate?: boolean; demo?: boolean } = {}) =>
  renderToStaticMarkup(createElement(SiteAccountCard, { applicationId: "a", prompt: { ...prompt, ...over }, canCreate: true, ...props }));

describe("the account card of another site", () => {
  it("names the site and offers to create", () => {
    const html = card();
    expect(html).toContain("careers.acme.com");
    expect(html).toContain("Create and sign in");
  });

  it("offers no button without a vault key, in demo mode, or when the last step is the user's", () => {
    expect(card({}, { canCreate: false })).not.toContain(">Create and sign in<");
    expect(card({}, { demo: true })).not.toContain("<button");
    expect(card({ finish: "Almost done: tick the box." })).not.toContain(">Create and sign in<");
  });

  it("says Oracle's step uses no password", () => {
    expect(card({ system: "oracle" })).toContain("no password");
  });
});

describe("Create and sign in on Today", () => {
  const items = [{ applicationId: "a", company: "Acme", role: "Engineer", host: "careers.acme.com", workday: false }];
  const render = (demo: boolean) => renderToStaticMarkup(createElement(CreateAndSignIn, { items, demo }));

  it("lists each job ticked with one button; demo mode is read only", () => {
    expect(render(false)).toMatch(/type="checkbox"[^>]*checked/);
    expect(render(false)).toContain('type="submit"');
    expect(render(true)).not.toContain('type="submit"');
  });
});
