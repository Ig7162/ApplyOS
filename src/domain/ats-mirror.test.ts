import { describe, expect, it } from "vitest";
import { checkKeywords } from "./ats-keywords";
import {
  analyzeResume,
  classifyHeading,
  detectColumns,
  findContact,
  findDateRange,
  findHeadings,
  glyphMarks,
  maskEmail,
  maskLink,
  maskName,
  maskPhone,
  maskText,
  resumeLines,
  type ExtractedResume,
  type TextItem,
} from "./ats-mirror";

const item = (text: string, x: number, y: number, size = 10, width = text.length * size * 0.45): TextItem => ({ text, x, y, width, size });
const right = (text: string, y: number) => item(text, 576 - text.length * 4.5, y);

const pdf = (items: TextItem[], over: Partial<ExtractedResume> = {}, images = 0): ExtractedResume => ({
  kind: "pdf",
  fileBytes: 40_000,
  pageCount: 1,
  pages: [{ width: 612, height: 792, items, images }],
  paragraphs: [],
  links: [],
  missingFonts: 0,
  images: 0,
  headerFooter: [],
  tables: 0,
  textBoxes: 0,
  declaredColumns: 1,
  truncated: false,
  ...over,
});

const clean = (): TextItem[] => [
  item("Jordan Avery", 250, 750, 20),
  item("910-555-1234 | jordan@example.com | github.com/javery", 150, 730, 9),
  item("Education", 36, 700, 12),
  item("University of North Carolina Wilmington", 36, 684),
  right("Expected December 2026", 684),
  item("BS in Computer Science", 36, 672),
  item("Experience", 36, 650, 12),
  item("Acme Robotics", 36, 634),
  right("Jun 2026 – Present", 634),
  item("Software Engineer Intern", 36, 622),
  item("• Built a deployment pipeline with GitHub Actions that cut release time in half for", 43, 610),
  item("the whole team", 52, 599),
  item("Initech", 36, 582),
  right("May 2025 – Aug 2025", 582),
  item("Developer", 36, 570),
  item("• Wrote TypeScript services backed by PostgreSQL", 43, 558),
  item("Projects", 36, 536, 12),
  item("Tracker | React, Node.js", 36, 520),
  item("• Shipped a tracker used by 40 students", 43, 508),
  item("Technical Skills", 36, 486, 12),
  item("Languages: TypeScript, Python", 36, 470),
];

describe("headings", () => {
  it.each([
    ["EXPERIENCE", "experience"],
    ["Work Experience:", "experience"],
    ["Professional Experience", "experience"],
    ["Personal Projects", "projects"],
    ["Technical Skills", "skills"],
    ["Core Competencies", "skills"],
    ["Skills & Technologies", "skills"],
    ["Education", "education"],
    ["Certifications", "other"],
    ["Where I have been", null],
  ])("%s", (text, expected) => expect(classifyHeading(text)).toBe(expected));

  it("reports a heading-like line it does not know, but not the name or a company", () => {
    const lines = resumeLines(pdf([item("JORDAN AVERY", 36, 750, 20), item("MY JOURNEY", 36, 700), item("Acme Robotics", 36, 680), item("• Built things for people", 43, 668)]));
    expect(findHeadings(lines)).toEqual([{ line: 1, text: "MY JOURNEY", section: null }]);
  });
});

describe("dates", () => {
  it.each([
    ["Jun 2026 – Present", "Jun 2026", "Present", "ok"],
    ["06/2026 - Present", "06/2026", "Present", "ok"],
    ["June 2025 to August 2025", "June 2025", "August 2025", "ok"],
    ["2025-06 - 2025-08", "2025-06", "2025-08", "ok"],
    ["Sept. 2025 — Current", "Sept. 2025", "Current", "ok"],
    ["Summer 2025", "Summer 2025", null, "season"],
    ["2023 - 2024", "2023", "2024", "year-only"],
    ["May '25 - Aug '25", "May '25", "Aug '25", "short-year"],
    ["May - Aug 2025", "May", "Aug 2025", "shared-year"],
    ["Expected December 2026", "December 2026", null, "ok"],
  ])("%s", (text, start, end, quality) => expect(findDateRange(text)).toMatchObject({ start, end, quality }));

  it("finds none where there is none", () => {
    expect(findDateRange("Marketing team, 40 people")).toBeNull();
    expect(findDateRange("910-555-1234")).toBeNull();
  });
});

describe("contact details", () => {
  it("masks each kind", () => {
    expect(maskEmail("isaiah@gmail.com")).toBe("i***@gmail.com");
    expect(maskPhone("(910) 555-1234")).toBe("***-***-1234");
    expect(maskLink("https://www.linkedin.com/in/jordan-avery/")).toBe("linkedin.com/in/j***");
    expect(maskLink("github.com/javery")).toBe("github.com/j***");
    expect(maskName("Jordan Avery")).toBe("Jordan A***");
    const masked = maskText("Jordan Avery jordan@example.com (910) 555-1234 javery.dev/work 12 Oak Tree Lane", "Jordan Avery");
    expect(masked).toBe("Jordan A*** j***@example.com ***-***-1234 javery.dev/w*** [street address]");
  });

  it("does not take technology names for links", () => {
    const text = "Socket.IO, ASP.NET/C#, Node.js/Express";
    expect(maskText(text, null)).toBe(text);
  });

  it("finds them, and no contact detail survives into the report", () => {
    const doc = pdf(clean());
    expect(findContact(resumeLines(doc))).toEqual({ name: "Jordan Avery", email: "jordan@example.com", phone: "910-555-1234", links: ["github.com/javery"] });
    const shown = JSON.stringify(analyzeResume(doc));
    for (const secret of ["jordan@", "555-1234", "javery", "Jordan Avery"]) expect(shown).not.toContain(secret);
  });
});

describe("a clean single-column resume", () => {
  const report = analyzeResume(pdf(clean()));

  it("parses roles, bullets, projects and education", () => {
    expect(report.roles.map((r) => [r.company, r.title, r.dates?.start, r.bullets.length])).toEqual([
      ["Acme Robotics", "Software Engineer Intern", "Jun 2026", 1],
      ["Initech", "Developer", "May 2025", 1],
    ]);
    expect(report.roles[0].bullets[0]).toContain("the whole team");
    expect(report.projects).toEqual([{ name: "Tracker", bullets: 1 }]);
    expect(report.education[0]).toMatchObject({ school: "University of North Carolina Wilmington", degree: "BS in Computer Science" });
  });

  it("passes the checklist and does not nag about location", () => {
    expect(report.checks.filter((c) => c.status === "fail" || c.status === "warn")).toEqual([]);
    expect(report.checks.find((c) => c.id === "location")).toMatchObject({ status: "info" });
    expect(report.checks.find((c) => c.id === "location")?.detail).toContain("Intentionally omitted is fine");
  });
});

describe("problems", () => {
  it("flags glyphs, but not an ordinary bullet or date dash", () => {
    expect(glyphMarks("• Jun 2026 – Present, “quoted”")).toEqual([]);
    expect(glyphMarks("• a → b").map((m) => m.kind)).toEqual(["arrow"]);
    expect(glyphMarks("A -> B").map((m) => m.kind)).toEqual(["arrow"]);
    expect(glyphMarks("e\ufb03cient \uf0e0 mail \ufffd ★").map((m) => m.kind)).toEqual(["ligature", "icon", "replacement", "symbol"]);
    expect(glyphMarks("E X P E R I E N C E").map((m) => m.kind)).toEqual(["spaced"]);
  });

  it("tells a left-aligned second column from right-aligned dates", () => {
    const rows = [700, 686, 672, 658, 644];
    const sidebar = ["Python", "Kubernetes and Docker", "SQL", "Teamwork skills", "Git"];
    const columns = pdf(rows.flatMap((y, i) => [item("Built the billing service", 36, y), item(sidebar[i], 400, y)]));
    expect(detectColumns(columns)).toBe(true);
    // Read the way a simple parser would: the two sides end up on one line.
    expect(resumeLines(columns)[0].text).toBe("Built the billing service   Python");
    const dates = ["May 2025", "June 2024 - August 2024", "2023", "Jun 2026 – Present", "Fall 2022"];
    expect(detectColumns(pdf(rows.flatMap((y, i) => [item("Acme", 36, y), right(dates[i], y)])))).toBe(false);
  });

  it("detects a scanned file", () => {
    const report = analyzeResume(pdf([], {}, 1));
    expect(report.checks[0]).toMatchObject({ id: "text", status: "fail" });
    expect(report.checks.some((c) => c.id === "email")).toBe(false);
  });

  it("fails unreadable dates, seasons, hidden links, text boxes and contact details in a header", () => {
    const items = clean().map((i) => (i.text === "May 2025 – Aug 2025" ? right("Summer 2025", i.y) : i.text === "Jun 2026 – Present" ? right("06.2026 onwards", i.y) : i));
    const report = analyzeResume(pdf(items, { links: ["https://linkedin.com/in/jordan-hidden", "mailto:jordan@example.com"], textBoxes: 1, headerFooter: ["jordan@example.com"] }));
    const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
    expect(status).toMatchObject({ dates: "fail", "dates-vague": "warn", "hidden-links": "warn", textboxes: "fail", header: "fail" });
    expect(report.roles[0].unreadableDate).toBe("06.2026 onwards");
    expect(JSON.stringify(report)).not.toContain("jordan-hidden");
  });

  it("warns about unrecognised and missing headings", () => {
    const report = analyzeResume(pdf(clean().map((i) => (i.text === "Experience" ? { ...i, text: "My Journey" } : i))));
    const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
    expect(status).toMatchObject({ "headings-unknown": "warn", "headings-missing": "fail" });
  });
});

describe("keywords", () => {
  it("separates written, only implied and missing", () => {
    const resume = "Built pipelines with GitHub Actions. TypeScript and Postgres.";
    expect(checkKeywords(resume, "We need TypeScript, PostgreSQL, CI/CD and Kubernetes.")).toEqual({
      found: expect.arrayContaining(["TypeScript", "PostgreSQL"]),
      implied: ["CI/CD"],
      missing: ["Kubernetes"],
    });
  });
});
