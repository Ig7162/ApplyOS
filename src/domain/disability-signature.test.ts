import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { mapAcknowledgment } from "./form-field-mapping";
import { buildCandidateAnswers } from "./candidate-answers";
import { gateReasons } from "./auto-submit-gate";
import { disabilityBox, disabilitySignatureValue, maySignDisability } from "./disability-signature";
import { reportEntry } from "./fill-report";
import { PERMISSIONS } from "./permissions";
import { createPreparedCapture } from "./prepared";

const signer = { autoESign: true, eSignatureName: "Zelda Quimby" };
const signed = (label: string, value: string) => reportEntry({ label, kind: "text", required: true, outcome: "FILLED", source: "eeo", value, signed: true });

describe("disability form signature", () => {
  it("knows the name and date boxes, never the ID", () => {
    expect(["Name*", "Your Name", "Date (MM/DD/YYYY)*", "Today's Date"].map(disabilityBox)).toEqual(["name", "name", "date", "date"]);
    expect(["Employee ID (if applicable)", "First Name", "Manager name", "Start date"].map(disabilityBox)).toEqual([null, null, null, null]);
  });

  it("needs the permission, a saved name and recorded consent", () => {
    expect(maySignDisability(signer, {})).toBe(true);
    expect(maySignDisability(signer, null)).toBe(false);
    expect(maySignDisability({ autoESign: false, eSignatureName: "Z" }, {})).toBe(false);
    expect(maySignDisability({ autoESign: true }, {})).toBe(false);
  });

  it("dates it in the user's time zone and the box's format", () => {
    const now = new Date("2026-03-04T02:00:00Z");
    expect(disabilitySignatureValue("date", signer, { now, timeZone: "Asia/Tokyo" })).toBe("03/04/2026");
    expect(disabilitySignatureValue("date", signer, { now })).toBe("03/03/2026");
    expect(disabilitySignatureValue("date", signer, { now, hint: "DD-MM-YYYY" })).toBe("03-03-2026");
  });

  it("is reported like other signatures and holds automatic submission", () => {
    const entries = [signed("Name", "Zelda Quimby"), signed("Date", "03/04/2026")];
    expect(entries[0]).toMatchObject({ outcome: "AUTO_ACK", source: "saved_answer", value: "Acknowledged automatically: Electronic signature", signed: true });
    const reasons = gateReasons({
      settings: { enabled: true, dailyCap: 10, allowAiEssays: true, blockedCompanies: [] },
      entries, page: { captcha: false, loginWall: false, validationErrors: false, fields: [], expectFields: false },
      company: "Acme", urls: ["https://jobs.lever.co/acme/1"], submittedToday: 0, alreadyPressed: false, humanTouched: false, eeoConsented: true, proven: true,
    });
    expect(reasons).toContain("Your typed signature is on this form, so submitting it is yours");
  });

  it("is never kept for a replay", () => {
    const capture = createPreparedCapture();
    capture.observe([{ label: "Name", kind: "text", filled: true, value: "Zelda Quimby", required: true, eeo: false }]);
    expect(capture.answers([signed("Name", "Zelda Quimby")])).toEqual([]);
  });

  it("is named in the permission's description", () => {
    expect(PERMISSIONS.find((p) => p.key === "esign")?.does).toMatch(/voluntary self-identification of disability/);
  });

  it("leaves a certification that bundles other promises to the user", () => {
    const answers = buildCandidateAnswers(resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] }, work: [], education: [] }), {});
    const label = "By typing your name below, I hereby certify that the answers that I have provided are complete and accurate to the best of my recollection and knowledge. I acknowledge and agree that I will abide by any applicable post-government employment conflicts of interest restrictions... Name:*";
    const result = mapAcknowledgment({ label, kind: "text", required: true }, { ...answers, ...signer, autoAcknowledge: true, autoCertify: true });
    expect(result?.kind).not.toBe("VALUE");
  });
});
