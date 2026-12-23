import { describe, expect, it } from "vitest";
import { activeSection, hasOwnBottomBar, hasShell } from "./nav";

describe("app shell", () => {
  it("marks the section a path belongs to", () => {
    expect(activeSection("/review/batch")).toBe("review");
    expect(activeSection("/jobs/watchlist")).toBe("jobs");
    expect(activeSection("/applications/abc/live")).toBe("applications");
    expect(activeSection("/outreach")).toBeNull();
    expect(activeSection("/jobsearch")).toBeNull();
  });

  it("is absent for signed-out pages, and yields to a page's own bottom bar", () => {
    expect(hasShell("/login")).toBe(false);
    expect(hasShell("/review")).toBe(true);
    expect(hasOwnBottomBar("/applications/abc/live")).toBe(true);
    expect(hasOwnBottomBar("/review/batch")).toBe(true);
    expect(hasOwnBottomBar("/applications")).toBe(false);
  });
});
