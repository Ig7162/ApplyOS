import { describe, expect, it } from "vitest";
import { classifyClick, type ClickContext } from "../worker/automation/generic/clicks";
import type { PageControl } from "../worker/automation/generic/scan";
import { homeAddressPart, isPostalCodeLabel } from "./home-address";
import { chooseSubmit, type ButtonFacts } from "./submit-button";

const button = (over: Partial<ButtonFacts>): ButtonFacts => ({
  selector: "s", text: "Submit Application", aria: "", full: "", submits: false, visible: true, disabled: false, scope: "near", after: true, form: 0, excluded: false, ...over,
});

describe("a Submit drawn as a link", () => {
  it("is the send control only with that exact wording and no button that sends", () => {
    expect(chooseSubmit([button({ link: true })], true)).toMatchObject({ ok: true, family: "send" });
    expect(chooseSubmit([button({ link: true, text: "Submit" })], true).ok).toBe(false);
    expect(chooseSubmit([button({ link: true, text: "Apply Now" })], true).ok).toBe(false);
    expect(chooseSubmit([button({ link: true }), button({ selector: "b", text: "Submit", scope: "other" })], true).ok).toBe(false);
  });

  it("is never pressed by the loop, whatever its element", () => {
    const context: ClickContext = { hasForm: true, entries: { experience: 0, education: 0 }, added: { experience: 0, education: 0 }, workday: false, workdayAccount: false };
    for (const text of ["Submit Application", "Submit", "Send application", "Review and submit", "Finish", "Complete application", "Apply", "Apply Now"]) {
      for (const role of ["link", "button"] as const) {
        const c: PageControl = { aid: "g1", selector: "s", role, text, type: "button", href: null, region: "main", section: "", inForm: true, disabled: false };
        expect(classifyClick(c, context), `${role} ${text}`).toBeNull();
      }
    }
  });
});

describe("a box labelled Postal", () => {
  it("is the ZIP code", () => {
    for (const label of ["Postal", "Postal *", "Postal/ZIP", "Zip/Postal"]) expect(isPostalCodeLabel(label), label).toBe(true);
    for (const label of ["Postal address", "Postal Service experience"]) expect(isPostalCodeLabel(label), label).toBe(false);
    expect(homeAddressPart("Postal")).toBeNull();
  });
});
