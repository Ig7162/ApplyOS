import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkdayCard } from "./workday-card";

vi.mock("@/app/applications/workday-actions", () => ({ chooseWorkdayAction: vi.fn(), signInMyselfAction: vi.fn() }));
vi.mock("@/app/profile/workday-actions", () => ({ revealWorkdayPasswordAction: vi.fn() }));

const prompt = {
  handoffId: "h", company: "Acme", tenantHost: "acme.wd1.myworkdayjobs.com", prepared: false, attempt: 1,
  account: { id: "a", email: "me@example.com", status: "ACTIVE" as const, passwordSeen: false, tenantHost: "acme.wd1.myworkdayjobs.com", company: "Acme", createdAt: new Date(0) },
};
const card = (hidePassword?: boolean) =>
  renderToStaticMarkup(createElement(WorkdayCard, { applicationId: "x", prompt, canCreate: true, ...(hidePassword === undefined ? {} : { hidePassword }) }));

describe("the Workday account card", () => {
  it("offers the password where it is not hidden", () => {
    expect(card()).toContain("Show password");
    expect(card()).toContain("password manager");
  });

  it("leaves the password out of a list, keeping the sign-in choices", () => {
    expect(card(true)).not.toContain("Show password");
    expect(card(true)).not.toContain("password manager");
    expect(card(true)).toContain("Sign in with the saved account");
    expect(card(true)).toContain("sign in myself");
  });
});
