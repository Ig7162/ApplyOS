import { describe, expect, it } from "vitest";
import { CsvImportError, MAX_CSV_ROWS, parseConnectedOn, parseConnectionsCsv, parseCsv } from "./connections-csv";
import { normalizeProfileUrl } from "./contacts";

const HEADER = "First Name,Last Name,URL,Email Address,Company,Position,Connected On";
const PREAMBLE = 'Notes:\r\n"When exporting your connection data, you may notice that some emails are missing, on purpose."\r\n\r\n';

describe("parseCsv", () => {
  it("handles quoted commas, doubled quotes, embedded newlines and a missing final newline", () => {
    expect(parseCsv('a,"b, c","say ""hi""","two\nlines"\r\nd,e"f,,')).toEqual([
      ["a", "b, c", 'say "hi"', "two\nlines"],
      ["d", 'e"f', "", ""],
    ]);
  });
});

describe("parseConnectionsCsv", () => {
  it("skips the notes preamble and BOM and reads rows", () => {
    const csv = `\uFEFF${PREAMBLE}${HEADER}\r\nAna,Lee,https://www.linkedin.com/in/Ana-Lee?trk=x,ana@example.com,"Acme, Inc.","Engineer, Platform",07 Mar 2024\r\n`;
    expect(parseConnectionsCsv(csv)).toEqual({
      skipped: 0,
      contacts: [{
        firstName: "Ana", lastName: "Lee", company: "Acme, Inc.", title: "Engineer, Platform",
        profileUrl: "https://www.linkedin.com/in/ana-lee", email: "ana@example.com", connectedOn: "2024-03-07",
      }],
    });
  });

  it("skips rows without a name and drops bad links, emails and dates", () => {
    const { contacts, skipped } = parseConnectionsCsv(`${HEADER}\n,,https://www.linkedin.com/in/x,,Acme,Eng,\nBo,,http://evil.example/in/bo,not-an-email,,,31 Feb 2024\n`);
    expect(skipped).toBe(1);
    expect(contacts).toEqual([{ firstName: "Bo", lastName: "", company: "", title: "", profileUrl: null, email: null, connectedOn: null }]);
  });

  it("rejects other files and too many rows", () => {
    expect(() => parseConnectionsCsv("name,phone\na,1")).toThrow(CsvImportError);
    expect(() => parseConnectionsCsv(`${HEADER}\n${"a,b,,,,,\n".repeat(MAX_CSV_ROWS + 1)}`)).toThrow(/more than/);
  });

  it("reads dates", () => {
    expect(parseConnectedOn("23 Dec 2026")).toBe("2026-12-23");
    expect(parseConnectedOn("yesterday")).toBeNull();
  });
});

describe("normalizeProfileUrl", () => {
  it.each([
    "http://www.linkedin.com/in/a",
    "https://linkedin.com.evil.example/in/a",
    "https://www.linkedin.com/company/a",
    "https://user@www.linkedin.com/in/a",
    "https://www.linkedin.com/in/a/details",
    "javascript:alert(1)",
  ])("drops %s", (u) => expect(normalizeProfileUrl(u)).toBeNull());
});
