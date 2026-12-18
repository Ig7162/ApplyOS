import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Playwright version pin", () => {
  it("Dockerfile PW_VERSION equals the exact playwright-core version in package.json", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const declared: string = pkg.dependencies["playwright-core"];
    expect(declared).toMatch(/^\d+\.\d+\.\d+$/); // exact, no range
    const dockerfile = readFileSync("docker/browser-runner/Dockerfile", "utf8");
    const arg = /ARG PW_VERSION=(\S+)/.exec(dockerfile)?.[1];
    expect(arg).toBe(declared);
  });
});
