import { describe, expect, it } from "vitest";
import { safeNextPath } from "./safe-redirect";

describe("safeNextPath", () => {
  it("allows relative paths", () => {
    expect(safeNextPath("/profile")).toBe("/profile");
    expect(safeNextPath("/a/b?x=1#y")).toBe("/a/b?x=1#y");
  });
  it.each(["https://evil.com", "//evil.com", "/\\evil.com", "javascript:alert(1)", "evil", "", "/a\nb", undefined, 5])(
    "rejects %j",
    (v) => expect(safeNextPath(v)).toBe("/dashboard"),
  );
  it("uses the given fallback", () => expect(safeNextPath("x", "/home")).toBe("/home"));
});
