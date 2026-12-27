import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// The phone view's taps and scrolls use a method noVNC does not publish: an upgrade must not lose it silently.
describe("noVNC pointer method", () => {
  it("is still there, takes canvas coordinates and respects viewOnly", () => {
    const source = readFileSync(createRequire(import.meta.url).resolve("@novnc/novnc"), "utf8");
    const body = source.slice(source.indexOf("\n    _sendMouse(x, y, mask) {"));
    const method = body.slice(0, body.indexOf("\n    }\n"));
    expect(method).toContain("this._viewOnly");
    expect(method).toContain("this._display.absX(x)");
    expect(method).toContain("this._display.absY(y)");
  });
});
