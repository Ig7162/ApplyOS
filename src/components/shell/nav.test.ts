import { describe, expect, it } from "vitest";
import { config } from "@/proxy";
import { activeSection, hasOwnBottomBar, hasShell, isUnderMore, PUBLIC_DOCS } from "./nav";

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
    expect(hasShell("/reset-password")).toBe(false);
    expect(hasShell("/review")).toBe(true);
    expect(hasOwnBottomBar("/applications/abc/live")).toBe(true);
    expect(hasOwnBottomBar("/applications/abc/ready")).toBe(true);
    expect(hasOwnBottomBar("/review/batch")).toBe(true);
    expect(hasOwnBottomBar("/applications")).toBe(false);
  });

  it("opens More on the sidebar for the pages it holds", () => {
    expect(isUnderMore("/network")).toBe(true);
    expect(isUnderMore("/insights")).toBe(true);
    expect(isUnderMore("/your-data")).toBe(true);
    expect(isUnderMore("/applications")).toBe(false);
    // Network is no longer a tab of its own: More holds it.
    expect(activeSection("/network")).toBeNull();
    expect(isUnderMore("/review")).toBe(false);
  });
});

describe("public pages", () => {
  it("keeps the shell for help, terms and privacy, which the shell hides from visitors", () => {
    for (const path of PUBLIC_DOCS) {
      expect(hasShell(path)).toBe(true);
      expect(isUnderMore(path)).toBe(true);
      expect(config.matcher.some((m) => m.startsWith(path))).toBe(false);
    }
  });
});
