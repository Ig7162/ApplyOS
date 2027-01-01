import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "@/domain/terms";
import HelpPage from "./help/page";
import PrivacyPage from "./privacy/page";
import TermsPage from "./terms/page";

// Privacy reads the server's settings on each visit; here that part stays behind its Suspense fallback.
vi.mock("next/server", () => ({ connection: () => new Promise<void>(() => {}) }));
vi.mock("@/lib/ai-companies-server", () => ({ configuredAi: () => [], recipients: () => [] }));

const html = (page: () => ReactNode) => renderToStaticMarkup(createElement(page));

describe("pages anyone can read", () => {
  it("mark terms and privacy as a draft of the current version", () => {
    for (const page of [TermsPage, PrivacyPage]) {
      const out = html(page);
      expect(out).toContain("Draft — not yet reviewed by a lawyer");
      expect(out).toContain(TERMS_VERSION);
      expect(out).toContain("[CONTACT EMAIL]");
      expect(out).toContain("[OPERATOR NAME]");
    }
  });

  it("shows help as four steps with drawings and no outside images", () => {
    const out = html(HelpPage);
    expect(out).toContain("What happens when I press Apply");
    expect(out.match(/<svg/g)).toHaveLength(4);
    expect(out).not.toContain("<img");
  });
});
