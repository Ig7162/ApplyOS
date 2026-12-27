import { describe, expect, it } from "vitest";
import { datePattern, formatDate, reformatValue, sameValue } from "./field-format";

const ctx = (message: string, label = "Field", kind = "text", placeholder?: string) => ({ message, label, kind, placeholder });

describe("reformatValue", () => {
  it.each([
    ["2027-01-04", ctx("Enter the date as MM/DD/YYYY"), "01/04/2027"],
    ["January 4, 2027", ctx("Use the format YYYY-MM-DD"), "2027-01-04"],
    ["2027-01-04", ctx("Invalid date", "Start date", "text", "dd/mm/yyyy"), "04/01/2027"],
    ["+1 910-555-0188", ctx("Phone must be 10 digits", "Phone", "tel"), "9105550188"],
    ["28403-1234", ctx("Enter a 5 digit zip code", "Zip"), "28403"],
    ["github.com/zq", ctx("Enter a valid URL starting with https://", "GitHub"), "https://github.com/zq"],
    ["$90,000", ctx("Numbers only"), "90000"],
    ["3.4 GPA", ctx("Must be a number", "GPA"), "3.4"],
  ])("rewrites %s", (value, context, wanted) => {
    expect(reformatValue(value, context)).toBe(wanted);
  });

  it.each([
    ["2027-01", ctx("Enter the date as MM/DD/YYYY")],
    ["80k", ctx("Numbers only")],
    ["2 to 3", ctx("Numbers only")],
    ["3.5", ctx("Must be a whole number")],
    ["not a link", ctx("Enter a valid URL", "Website", "url")],
    ["Zelda", ctx("This field is required")],
    ["555-0188", ctx("Phone must be 10 digits", "Phone", "tel")],
    ["01/04/2027", ctx("Enter the date as MM/DD/YYYY")],
  ])("leaves %s", (value, context) => {
    expect(reformatValue(value, context)).toBeNull();
  });
});

describe("sameValue", () => {
  it("allows the site's formatting and nothing else", () => {
    expect(sameValue("+1 910-555-0188", "(910) 555-0188")).toBe(true);
    expect(sameValue("January 4, 2027", "2027-01-04")).toBe(true);
    expect(sameValue("3.4", "3.40")).toBe(true);
    expect(sameValue("Zelda", "ZELDA ")).toBe(true);
    expect(sameValue("910-555-0188", "910-555-0189")).toBe(false);
    expect(sameValue("2027-01-04", "2027-01-05")).toBe(false);
    expect(sameValue("Zelda", "Intern")).toBe(false);
  });

  it("reads date patterns", () => {
    expect(datePattern("mm / dd / yyyy")).toBe("MM/DD/YYYY");
    expect(datePattern("MM/YYYY")).toBe("MM/YYYY");
    expect(datePattern("your answer")).toBeNull();
    expect(formatDate("2027-01", "MM/YYYY")).toBe("01/2027");
  });
});
