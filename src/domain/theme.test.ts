import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseThemeCookie, THEME_SCRIPT, themeCookie } from "./theme";

/** Runs the head script against a fake document and returns the attribute it set. */
function applied(cookie: string): string | null {
  let attribute: string | null = null;
  const document = { cookie, documentElement: { setAttribute: (_: string, value: string) => void (attribute = value) } };
  new Function("document", THEME_SCRIPT)(document);
  return attribute;
}

describe("theme cookie", () => {
  it.each([
    ["theme=dark", "dark"],
    ["a=1; theme=light; b=2", "light"],
    ["", "system"],
    ["theme=sepia", "system"],
    ["theme=", "system"],
    ["mytheme=dark", "system"],
    ["theme=darker", "system"],
  ])("reads %j as %s, in the parser and in the head script", (cookie, theme) => {
    expect(parseThemeCookie(cookie)).toBe(theme);
    expect(applied(cookie)).toBe(theme === "system" ? null : theme);
  });

  it("round-trips a choice, and removes the cookie for system", () => {
    expect(parseThemeCookie(themeCookie("dark"))).toBe("dark");
    expect(themeCookie("system")).toContain("Max-Age=0");
    expect(themeCookie("light", true)).toContain("; Secure");
  });
});

describe("theme tokens", () => {
  it("give an explicit dark choice the same values as the system dark theme", () => {
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    const blocks = [...css.matchAll(/\/\* dark tokens \*\/([\s\S]*?)\/\* end dark tokens \*\//g)].map((m) => m[1]!.replace(/\s+/g, " ").trim());
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toBe(blocks[1]);
  });
});
