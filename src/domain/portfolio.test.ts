import { describe, expect, it } from "vitest";
import { gapHref, buildPortfolio, escapeMarkdown, renderPortfolioHtml, renderReadme, techBadge, webUrl } from "./portfolio";
import { acceptPolish, buildPolishMessages } from "./portfolio-polish";
import { buildSourceResume, resumeFactsSchema } from "./resume-facts";
import { sampleResume } from "./resume-test-data";

const NOW = new Date("2026-12-23T00:00:00Z");
const source = (patch: Partial<typeof sampleResume> = {}, facts = {}) => buildSourceResume({ ...sampleResume, ...patch }, resumeFactsSchema.parse(facts));
const withEducation = () => source({ education: [{ institution: "UNCW", degree: "BS", field: "Computer Science", endDate: "2026-12", gpa: "3.9" }] });
const everything = (s = withEducation(), options = {}) => {
  const p = buildPortfolio(s, options, NOW);
  return `${JSON.stringify(p)}\n${renderPortfolioHtml(p)}\n${renderReadme(p)}`;
};

describe("buildPortfolio", () => {
  it("leaves out phone, location, email and GPA by default", () => {
    const out = everything();
    for (const secret of ["910-555-0100", "Wilmington", "28403", "jane@example.com", "3.9"]) expect(out).not.toContain(secret);
    expect(out).toContain("UNCW, expected Dec 2026");
  });

  it("adds email and GPA only on opt-in, and never puts the email in the README", () => {
    const p = buildPortfolio(withEducation(), { showEmail: true, showGpa: true }, NOW);
    expect(renderPortfolioHtml(p)).toContain("<details><summary>Contact me</summary><a href=\"mailto:jane@example.com\">");
    expect(renderPortfolioHtml(p)).toContain("GPA 3.9");
    expect(renderReadme(p)).not.toContain("jane@example.com");
  });

  it("omits free text that holds contact details or says where the person lives", () => {
    const s = source({
      basics: { ...sampleResume.basics, summary: "I build tools. I live in Wilmington. Call 910-555-0100." },
      projects: [{ name: "Thing", highlights: ["Mail me at jane@example.com", "Ships from 12 Oak Street"] }],
    });
    const p = buildPortfolio(s, {}, NOW);
    expect(p.about).toBe("I build tools.");
    expect(p.projects[0].bullets).toEqual([]);
    expect(everything(s)).not.toMatch(/Oak Street|910-555|jane@example|live in Wilmington/);
  });

  it("lists gaps without inventing anything", () => {
    const s = source({ projects: [{ name: "Smart Warehouse", highlights: ["Added JWT login"] }] });
    const { gaps, experience } = buildPortfolio(s, {}, NOW);
    expect(gaps).toEqual(expect.arrayContaining(["Add a link for Smart Warehouse", "Add a metric to the JWT bullet (Smart Warehouse)", "Add your LinkedIn link"]));
    expect(experience[0].bullets).toEqual(["Worked on CI with Playwright and GitHub Actions"]);
  });

  it("accepts only plain web links", () => {
    for (const bad of ["javascript:alert(1)", "mailto:a@b.co", "tel:+19105550100", "https://user:pw@example.com", "https://wa.me/19105550100"]) {
      expect(webUrl(bad)).toBeNull();
    }
    expect(webUrl("https://github.com/jane")).toBe("https://github.com/jane");
  });
});

describe("rendering", () => {
  const evil = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
  const hostile = () =>
    source({
      basics: { ...sampleResume.basics, fullName: evil, summary: evil, links: [{ label: "x", url: 'https://example.com/"onmouseover="alert(1)' }] },
      work: [{ company: evil, title: evil, startDate: "2026-01", endDate: null, highlights: [evil] }],
      education: [{ institution: evil, degree: evil }],
      skills: [{ name: evil, keywords: [evil] }],
      projects: [{ name: evil, url: "javascript:alert(1)", highlights: [evil] }],
    }, { projects: [{ name: evil, technologies: ["<b>"], bullets: [{ text: evil }] }] });

  it("escapes all user text in HTML and Markdown", () => {
    const p = buildPortfolio(hostile(), {}, NOW);
    const html = renderPortfolioHtml(p);
    expect(html).not.toMatch(/<script|<img|<b>|javascript:|"onmouseover/);
    expect(html).toContain("&lt;script&gt;");
    expect(renderReadme(p)).not.toMatch(/<script|<img|<b>|javascript:/);
    expect(escapeMarkdown("[x](y) # <a>")).toBe("\\[x\\](y) \\# &lt;a&gt;");
  });

  it("renders the README with projects, badges, current role and profile links", () => {
    const s = source({ projects: [{ name: "Smart Warehouse", url: "https://github.com/jane/sw", highlights: ["Cut picking time 30%"] }] }, {
      projects: [{ name: "Smart Warehouse", technologies: ["Node.js", "scikit-learn"], bullets: [{ text: "Cut picking time 30%" }] }],
    });
    const md = renderReadme(buildPortfolio(s, {}, NOW));
    expect(md).toContain("# Jane Doe");
    expect(md).toContain("### [Smart Warehouse](https://github.com/jane/sw)");
    expect(md).toContain("Currently: Engineer Intern at Ohana");
    expect(md).toContain("- [GitHub](https://github.com/jane)");
    expect(techBadge("scikit-learn")).toBe("![scikit-learn](https://img.shields.io/badge/scikit--learn-555555)");
  });
});

describe("polish", () => {
  const reply = (about: string) => JSON.stringify({ about });

  it("accepts only claims the data backs", () => {
    const s = source();
    expect(acceptPolish(reply("I write TypeScript. My CI work uses Playwright."), s)).toBe("I write TypeScript. My CI work uses Playwright.");
    for (const bad of ["I served 5000 users.", "I run Kubernetes clusters.", "Reach me at jane@example.com.", "I write TypeScript. Zorblat is my tool."]) {
      expect(acceptPolish(reply(bad), s)).toBeNull();
    }
    expect(acceptPolish("not json", s)).toBeNull();
  });

  it("sends no contact details, location or GPA to the model", () => {
    const sent = JSON.stringify(buildPolishMessages(withEducation()));
    for (const secret of ["jane@example.com", "910-555-0100", "Wilmington", "28403", "3.9", "github.com"]) expect(sent).not.toContain(secret);
  });
});

describe("gapHref", () => {
  it("points a gap at the tab that fixes it", () => {
    expect(gapHref("Add your GitHub link")).toBe("/profile?tab=basics");
    expect(gapHref("Add a summary for the About section")).toBe("/profile?tab=basics");
    expect(gapHref("Add a link for Tide Tracker")).toBe("/profile?tab=experience");
    expect(gapHref("Add a project")).toBe("/profile?tab=experience");
  });
});
