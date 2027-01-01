import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthForm } from "./auth-form";

const render = (mode: "login" | "signup", next?: string) => renderToStaticMarkup(createElement(AuthForm, { mode, next, action: async () => ({}) }));

describe("auth form", () => {
  it("signs in, carrying the next path and linking to signup", () => {
    const html = render("login", "/jobs");
    expect(html).toContain('name="next" value="/jobs"');
    expect(html).toContain('href="/signup"');
    expect(html).not.toContain('name="name"');
    for (const [, id] of html.matchAll(/<label for="([^"]+)"/g)) expect(html).toContain(`id="${id}"`);
  });

  it("signs up with a name and a 12 character password", () => {
    const html = render("signup");
    expect(html).toContain('name="name"');
    expect(html).toContain('minLength="12"');
    expect(html).toContain('href="/login"');
  });

  it("asks for agreement with an unticked required box, on sign-up only", () => {
    const html = render("signup");
    const box = html.match(/<input type="checkbox"[^>]*>/)![0];
    expect(box).toContain('name="acceptedTerms"');
    expect(box).toContain("required");
    expect(box).not.toContain("checked");
    expect(html).toContain('href="/terms"');
    expect(html).toContain('href="/privacy"');
    expect(render("login")).not.toContain('type="checkbox"');
    expect(render("login")).toContain('href="/help"');
  });
});
