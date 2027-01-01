import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { menuItemClass } from "./menu-item";

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []));

describe("menuItemClass", () => {
  // A server component that imports a constant from a "use client" module gets a reference, not the string.
  it("lives in a module a server component can read", () => {
    expect(readFileSync(join(__dirname, "menu-item.ts"), "utf8")).not.toMatch(/^["']use client["']/m);
    expect(menuItemClass).toContain("min-h-11");
    const wrong = sources(join(__dirname, "../..")).filter((f) => /import[^;]*\bmenuItemClass\b[^;]*row-menu/.test(readFileSync(f, "utf8")));
    expect(wrong).toEqual([]);
  });
});
