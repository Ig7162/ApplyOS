import { chooseComboboxOption } from "./form-field-mapping";
import { chooseSelectOption } from "./select-choice";
import { describe, expect, it } from "vitest";
import { isEmptyValue, isPlaceholderOption, settleFilled } from "./empty-value";

const empty = (value: string, field: Parameters<typeof isEmptyValue>[1] = {}, extra: Partial<Parameters<typeof isEmptyValue>[0]> = {}) => isEmptyValue({ value, ...extra }, field);

describe("isEmptyValue", () => {
  it.each(["", "   ", "(___) ___-____", "__/__/____", "MM/DD/YYYY", "mm/dd/yyyy", "DD", "YYYY", "Select...", "Choose one", "-- Select --", "-- None --", "http://", "https://", "www."])("%j is empty", (v) => {
    expect(empty(v)).toBe(true);
  });

  it("a value equal to the placeholder is empty", () => {
    expect(empty("Enter your city", {}, { placeholders: ["Enter your  city"] })).toBe(true);
  });

  it("a sample placeholder that matches a real answer is not emptiness", () => {
    expect(empty("New York", { label: "City" }, { placeholders: ["New York"] })).toBe(false);
    expect(empty("John", { label: "First Name*" }, { placeholders: ["John"] })).toBe(false);
    expect(empty("First Name", { label: "First Name*" }, { placeholders: ["First Name"] })).toBe(true);
    expect(empty("Legal surname", { label: "Legal surname*" }, { placeholders: ["Legal surname"] })).toBe(true);
  });

  it("a phone box holding a dial code is empty", () => {
    expect(empty("+1", { kind: "tel" })).toBe(true);
    expect(empty("+1 (___) ___-____", { kind: "tel" })).toBe(true);
  });

  it.each([
    ["Jane", {}], ["N/A", {}], ["None", {}], ["D", {}], ["0", {}], ["$0", { label: "Desired salary", required: false }], ["3.5", {}],
    ["https://github.com/jdoe", {}], ["www.example.org", {}], ["(919) 555-0100", { kind: "tel" }], ["12345", {}], ["01/04/2027", {}], ["Choose Health", {}], ["100000", { label: "Salary", required: true }],
  ] as const)("%j is a real value", (v, field) => {
    expect(empty(v, field, { placeholders: ["City"] })).toBe(false);
  });

  it("zero is empty only in a required pay box nobody touched", () => {
    const pay = { label: "Desired salary*", required: true };
    expect(empty("$0", pay, { untouched: true })).toBe(true);
    expect(empty("0", pay, { untouched: false })).toBe(false);
    expect(empty("0", { label: "Years managing people", required: true }, { untouched: true })).toBe(false);
  });

  it("tells a placeholder option from a real None", () => {
    expect(isPlaceholderOption("-- None --", { first: true })).toBe(true);
    expect(isPlaceholderOption("None", { emptyValue: true })).toBe(true);
    expect(isPlaceholderOption("None", { first: true })).toBe(false);
    expect(isPlaceholderOption("None", {})).toBe(false);
    expect(isPlaceholderOption("United States", { disabled: true })).toBe(true);
  });

  it("a site's own \"No answer\" is empty, and an answer that only sounds like it is not", () => {
    const relocate = { kind: "select", label: "Are you willing to relocate?*", required: true };
    for (const v of ["No answer", "- No Answer -", "Not specified", "No selection"]) {
      expect(empty(v, relocate, { option: { first: true } }), v).toBe(true);
      expect(empty(v, relocate, { option: { initial: true } }), v).toBe(true);
      expect(empty(v, { ...relocate, kind: "combobox" }), v).toBe(true);
      // Picked further down the list: the user's.
      expect(empty(v, relocate, { option: { first: false, initial: false } }), v).toBe(false);
    }
    for (const v of ["No", "Yes", "None", "N/A", "Prefer not to answer", "I do not wish to answer", "No answer key experience"]) expect(empty(v, relocate, { option: { first: true, initial: true } }), v).toBe(false);
    expect(empty("No answer", { kind: "text", label: "Comments" })).toBe(false);
    expect(empty("No answer", { kind: "select", label: "Gender" }, { option: { first: true } })).toBe(false);
    expect(settleFilled({ filled: true, ...relocate, held: { value: "No answer", option: { first: true } } })).toMatchObject({ filled: false });
  });

  it("settles a read field and drops the value", () => {
    expect(settleFilled({ filled: true, kind: "text", held: { value: "MM/DD/YYYY" } })).toEqual({ filled: false, kind: "text" });
    expect(settleFilled({ filled: true, held: { value: "Jane" } })).toEqual({ filled: true });
  });
});

describe("a list showing that nothing was chosen", () => {
  it("as the site's own first entry is empty, and is never picked; a decline is an answer", () => {
    for (const text of ["No answer", "No Answer", "-- No answer --", "Not specified", "None selected", "(No Answer)"]) {
      expect(isEmptyValue({ value: text, option: { emptyValue: false, first: true } })).toBe(true);
      expect(isEmptyValue({ value: text }, { kind: "combobox" })).toBe(true);
    }
    for (const text of ["I don't wish to answer", "I do not want to answer", "Prefer not to say", "None", "No"]) {
      expect(isEmptyValue({ value: text, option: { emptyValue: false } }, { kind: "select" })).toBe(false);
    }
    expect(chooseSelectOption("Relocate?", ["No answer", "Yes, I will", "No, I will not"], "No", { match: "contains" })).toBe(2);
    // Radio groups keep the option in the list; it is still never picked.
    expect(chooseComboboxOption(["No answer", "Yes, I will", "No, I will not"], "No", [], "contains")).toBe(2);
  });
});
