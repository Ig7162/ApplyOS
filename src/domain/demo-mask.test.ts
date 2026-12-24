import { describe, expect, it } from "vitest";
import { contactName, createMasker, DEMO, demoLink, emptyIdentity, schoolForms, type DemoIdentity } from "./demo-mask";

const identity: DemoIdentity = {
  ...emptyIdentity(),
  names: ["Jordan Quill Harper"],
  emails: ["jqh.codes@gmail.com", "apply+jordan@fastmail.com"],
  phones: ["+1 910-555-7788"],
  cities: ["Wilmington"],
  regions: ["NC"],
  postalCodes: ["28403"],
  links: ["https://www.linkedin.com/in/jordan-harper-9a/", "https://github.com/jqharper", "https://jordanharper.dev"],
  schools: ["University of North Carolina Wilmington"],
  employers: ["Brightloop, Inc."],
};
const masker = createMasker(identity, { hideSchool: false, hideEmployers: false });
const hidden = createMasker(identity, { hideSchool: true, hideEmployers: true });

describe("demo mask: free text", () => {
  it.each([
    ["Jordan Quill Harper", DEMO.name],
    ["JORDAN HARPER", DEMO.name],
    ["Harper, Jordan", DEMO.name],
    ["Hi jordan, thanks", "Hi Alex, thanks"],
    ["Ms. HARPER", "Ms. Rivera"],
    ["Jordan_Harper_Resume.pdf", "Alex Rivera_Resume.pdf"],
    ["user jqharper", `user ${DEMO.handle}`],
  ])("replaces name parts, whatever the case: %s", (input, out) => {
    expect(masker.text(input)).toBe(out);
  });

  it("leaves longer words alone", () => {
    expect(masker.text("Harperville and Jordanian")).toBe("Harperville and Jordanian");
  });

  it("replaces the user's emails, and anyone else's", () => {
    expect(masker.text("Mail JQH.Codes@gmail.com or apply+jordan@fastmail.com")).toBe(`Mail ${DEMO.email} or ${DEMO.email}`);
    expect(masker.text("recruiter: sam@corp.io")).toBe(`recruiter: ${DEMO.contactEmail}`);
    expect(masker.text("j***@gmail.com")).toBe(DEMO.maskedEmail);
    expect(masker.text(DEMO.email)).toBe(DEMO.email);
  });

  it.each(["910-555-7788", "(910) 555-7788", "+1 910 555 7788", "9105557788", "+19105557788", "call 704.555.1234"])("replaces the phone in %s", (input) => {
    const out = masker.text(input);
    expect(out).toContain(DEMO.phone);
    expect(out).not.toMatch(/7788|1234/);
  });

  it("hides the last four digits a report keeps, and leaves ids alone", () => {
    expect(masker.text("***7788")).toBe(DEMO.maskedPhone);
    expect(masker.text("job 4012345678, 1,000,000 rows")).toBe("job 4012345678, 1,000,000 rows");
  });

  it("replaces links with example.com placeholders", () => {
    expect(masker.text("see linkedin.com/in/jordan-harper-9a and https://github.com/jqharper/tool")).toBe(`see ${DEMO.linkedin} and ${DEMO.github}`);
    expect(masker.text("https://jordanharper.dev/work")).toBe(DEMO.website);
    expect(masker.text("https://www.linkedin.com/in/someone-else")).toBe(DEMO.linkedin);
    expect(demoLink("https://jqharper.github.io")).toBe(DEMO.github);
  });

  it("changes only personal parts of a whole web address", () => {
    const job = "https://boards.greenhouse.io/wilmington/jobs/123";
    expect(masker.text(job)).toBe(job);
  });

  it("moves the city and removes street and postal code", () => {
    expect(masker.text("Wilmington, NC")).toBe(DEMO.place);
    expect(masker.text("Wilmington, North Carolina 28403")).toBe(DEMO.place);
    expect(masker.text("living in wilmington")).toBe(`living in ${DEMO.city}`);
    expect(masker.text("412 Oak Hollow Road, Wilmington, NC 28403")).toBe(DEMO.place);
    expect(masker.text("28403")).toBe("");
  });

  it("keeps the school and employer unless asked to hide them", () => {
    const text = "BS, UNC Wilmington. Intern at Brightloop";
    expect(masker.text(text)).toBe(text);
    expect(hidden.text(text)).toBe(`BS, ${DEMO.school}. Intern at ${DEMO.employer}`);
    expect(schoolForms("University of North Carolina Wilmington")).toContain("UNCW");
  });
});

describe("demo mask: view models", () => {
  it.each([
    ["First Name", "Jordan", DEMO.first],
    ["Last name", "Harper", DEMO.last],
    ["Full legal name", "J. Q. H.", DEMO.name],
    ["Email Address", "other@x.org", DEMO.email],
    ["Mobile phone", "***7788", DEMO.maskedPhone],
    ["LinkedIn Profile", "https://linkedin.com/in/x", DEMO.linkedin],
    ["Location (City)", "Leland, NC", DEMO.place],
    ["Street address", "9 Elm", ""],
    ["Zip code", "28412", ""],
  ])("answers under %s", (label, value, out) => {
    expect(masker.field(label, value)).toBe(out);
  });

  it("walks objects, keeping ids, enums, dates and paths", () => {
    const at = new Date();
    const out = masker.deep({
      id: "Jordan",
      at,
      status: "AWAITING_HUMAN",
      url: "/network?company=Harper",
      entries: [{ label: "Street address", value: "9 Elm St", outcome: "FILLED" }],
      names: new Map([["a", "Jordan"]]),
      note: null,
    });
    expect(out).toMatchObject({ id: "Jordan", status: "AWAITING_HUMAN", url: "/network?company=Harper", note: null });
    expect(out.at).toBe(at);
    expect(out.entries[0]).not.toHaveProperty("value");
    expect(out.names.get("a")).toBe(DEMO.first);
  });

  it("turns other people into initials", () => {
    expect(contactName("Priya Natarajan")).toBe("PN Contact");
    const withPriya = masker.withPeople([{ firstName: "Priya", lastName: "Natarajan" }]);
    expect(withPriya.text("Hi Priya, from Jordan. cc Priya Natarajan")).toBe("Hi PN Contact, from Alex. cc PN Contact");
  });
});
