import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { approveBlockedReason } from "./approve-gate";
import { verificationLabel, verifyClaims } from "./claim-verification";
import { lintChip } from "./lint-copy";
import { buildSourceResume, resumeFactsSchema } from "./resume-facts";
import { confirmClaims, hasErrors, isBypassable, lintTailoredResume, type ClaimRef, type LintIssue } from "./resume-lint";
import { applyEdits, assembleTailored, parseTailorReply } from "./resume-tailor";

const SUPPORT = "Built a support system that reduced triage time 52%";
const source = buildSourceResume(
  resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Jane Doe", email: "jane@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
    work: [{ company: "Ohanafy", title: "Intern", startDate: "2026-06", endDate: null, highlights: [SUPPORT] }],
    education: [],
    skills: [{ name: "Tools", keywords: ["Apex"] }],
  }),
  resumeFactsSchema.parse({ work: [], projects: [] }),
);

const tailor = (text: string) =>
  assembleTailored(source, parseTailorReply(JSON.stringify({ experience: [{ id: "w0", bullets: [{ source: 0, text }] }], projects: [], skills: [{ name: "Tools", keywords: ["Apex"] }] })));
const lint = (c: ReturnType<typeof tailor>) => lintTailoredResume(c, source, "");
const refs = (issues: LintIssue[]) => issues.map((i) => ({ at: i.at ?? "", code: i.code, message: i.message }) as ClaimRef);
const confirmAll = (c: ReturnType<typeof tailor>) => confirmClaims(c, lint(c).issues, refs(lint(c).issues), "2026-12-23T00:00:00.000Z");

const FLAGGED = `${SUPPORT} for 900 users with Docker`;

describe("confirmed claims", () => {
  it("turns a flagged number and technology into the user's own claim", () => {
    const before = tailor(FLAGGED);
    expect(lint(before).issues.filter(isBypassable)).toHaveLength(2);
    const after = confirmAll(before);
    const report = lint(after);
    expect(hasErrors(report)).toBe(false);
    expect(report.issues.filter((i) => i.confirmed).map((i) => lintChip(i).label)).toEqual(["Your claim (confirmed)", "Your claim (confirmed)"]);
    expect(after.confirmations?.[0]).toMatchObject({ at: "w0:0", text: FLAGGED, confirmedAt: "2026-12-23T00:00:00.000Z" });
    const v = verifyClaims(after, source, report.issues);
    expect(v.bullets["w0:0"]!.status).toBe("claimed");
    expect(v).toMatchObject({ allVerified: false, needsLook: 0, ownClaims: 2 });
    expect(verificationLabel(v)).toBe("Numbers and tools match your profile, with 2 of your own claims");
  });

  it("confirms one finding at a time", () => {
    const c = tailor(FLAGGED);
    const one = confirmClaims(c, lint(c).issues, refs(lint(c).issues).filter((r) => r.message.includes("900")), "2026-12-23T00:00:00.000Z");
    expect(lint(one).issues.filter(isBypassable)).toHaveLength(1);
    expect(verifyClaims(one, source, lint(one).issues).bullets["w0:0"]!.status).toBe("fix");
  });

  it("never takes a placeholder", () => {
    const c = confirmAll(tailor(`${SUPPORT} for [X] users`));
    const errors = lint(c).issues.filter((i) => i.severity === "error");
    expect(errors.map((i) => i.code)).toEqual(["placeholder"]);
    expect(errors.some(isBypassable)).toBe(false);
    // A hand-written confirmation changes nothing either.
    const forged = { ...c, confirmations: [{ at: "w0:0", code: "unsupported_tech" as const, message: errors[0]!.message, text: c.experience[0]!.bullets[0]!.text, confirmedAt: "2026-12-23T00:00:00.000Z" }] };
    expect(hasErrors(lint(forged))).toBe(true);
    expect(approveBlockedReason({ status: "DRAFT", previewed: true, unsaved: false, errors: 1, placeholders: 1 })).toMatch(/placeholder/);
  });

  it("is cleared by an edit, even one that is undone", () => {
    const confirmed = confirmAll(tailor(FLAGGED));
    const edited = applyEdits(confirmed, { "w0:0": `${FLAGGED} daily` });
    expect(edited.confirmations).toEqual([]);
    const restored = applyEdits(edited, { "w0:0": FLAGGED });
    expect(hasErrors(lint(restored))).toBe(true);
    expect(applyEdits(confirmed, {}).confirmations).toHaveLength(2);
  });

  it("names what was checked, and never more", () => {
    expect(verificationLabel({ needsLook: 0, ownClaims: 0, saysMore: 0 })).toBe("✓ Numbers and tools match your profile");
    expect(verificationLabel({ needsLook: 0, ownClaims: 1, saysMore: 0 })).toBe("Numbers and tools match your profile, with 1 of your own claims");
    expect(verificationLabel({ needsLook: 2, ownClaims: 1, saysMore: 1 })).toBe("2 claims need a look");
    expect(verificationLabel({ needsLook: 0, ownClaims: 0, saysMore: 1 })).toBe("1 line says more than yours: check it");
  });
});
