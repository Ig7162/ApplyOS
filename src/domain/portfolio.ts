import { scrubContact } from "./ai-answer";
import { numbersIn } from "./resume-lint";
import { formatMonth, type SourceResume } from "./resume-facts";
import { termsIn } from "./resume-terms";

/**
 * The public portfolio page and GitHub profile README, built from the candidate's own data. Pure.
 * Allowlist by construction: phone, location, preferences and EEO answers are never read into the model; email and GPA
 * only on opt-in. Nothing is invented: every line is the user's text (or their approved AI polish of it).
 */

export interface PortfolioOptions {
  showEmail?: boolean;
  showGpa?: boolean;
  /** An AI-polished "about" that already passed `acceptPolish`. */
  about?: string;
}

export interface PortfolioLink {
  kind: "LinkedIn" | "GitHub" | "Website";
  url: string;
}

export interface Portfolio {
  name: string;
  headline: string;
  school?: string;
  about?: string;
  currentRole?: string;
  experience: Array<{ title: string; company: string; dates: string; bullets: string[] }>;
  projects: Array<{ name: string; tech: string[]; bullets: string[]; url?: string }>;
  skills: Array<{ name: string; keywords: string[] }>;
  education: Array<{ institution: string; credential: string; graduation?: string; gpa?: string }>;
  links: PortfolioLink[];
  email?: string;
  /** What to fix on the profile. Shown to the owner only, never exported. */
  gaps: string[];
}

const HEADLINE = "Software Engineer";
const STREET_RE = /\b\d{1,6}\s+(?:[A-Z][\w.'-]*\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Boulevard|Blvd|Court|Ct|Way|Place|Pl)\b/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const hasContact = (text: string): boolean => scrubContact(text, Number.MAX_SAFE_INTEGER) !== text || STREET_RE.test(text);
const oneLine = (text: string): string => text.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim();

/** Only plain web links: no mailto:, tel:, javascript: or embedded credentials. */
export function webUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
    return hasContact(decodeURIComponent(u.href)) ? null : u.href;
  } catch {
    return null;
  }
}

function linkKind(url: string): PortfolioLink["kind"] {
  const host = new URL(url).hostname.toLowerCase();
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return "LinkedIn";
  if (host === "github.com") return "GitHub";
  return "Website";
}

/** A short name for a bullet in the checklist: an acronym or technology in it, else its first words. */
function bulletLabel(text: string): string {
  const acronym = /\b[A-Z]{2,6}\b/.exec(text)?.[0];
  const term = acronym ?? termsIn(text)[0]?.name;
  return term ? `the ${term} bullet` : `"${text.split(" ").slice(0, 5).join(" ")}…"`;
}

export function buildPortfolio(source: SourceResume, options: PortfolioOptions = {}, now: Date = new Date()): Portfolio {
  const gaps: string[] = [];
  const clean = (value: string, where: string): string | null => {
    const v = oneLine(value);
    if (!v) return null;
    if (!hasContact(v)) return v;
    gaps.push(`Left out text in ${where} that looks like a phone number, email or street address`);
    return null;
  };
  const cleanAll = (values: string[], where: string) => values.flatMap((v) => clean(v, where) ?? []);
  const bullets = (values: string[], where: string) => {
    const out = cleanAll(values, where);
    for (const b of out) if (numbersIn(b).length === 0) gaps.push(`Add a metric to ${bulletLabel(b)} (${where})`);
    return out;
  };

  const experience = source.experience.map((e) => {
    const title = clean(e.title, "a job title") ?? "";
    const company = clean(e.company, "a company name") ?? "";
    return { title, company, dates: e.dates, bullets: bullets(e.bullets.map((b) => b.text), company || "experience") };
  });

  const projects = source.projects.flatMap((p) => {
    const name = clean(p.name, "a project name");
    if (!name) return [];
    const url = webUrl(p.url);
    const tech = cleanAll(p.technologies, name);
    if (!url) gaps.push(`Add a link for ${name}`);
    if (tech.length === 0) gaps.push(`Add the tech stack for ${name}`);
    const own = bullets(p.bullets.map((b) => b.text), name);
    if (own.length === 0) gaps.push(`Add a bullet describing ${name}`);
    return [{ name, tech, bullets: own, ...(url ? { url } : {}) }];
  });
  if (projects.length === 0) gaps.push("Add a project");

  const skills = source.skills.flatMap((s) => {
    const keywords = cleanAll(s.keywords, "skills");
    return keywords.length > 0 ? [{ name: clean(s.name, "skills") ?? "Skills", keywords }] : [];
  });

  const today = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const education = [...source.education]
    .sort((a, b) => (b.endDate ?? "").localeCompare(a.endDate ?? ""))
    .flatMap((e) => {
      const institution = clean(e.institution, "education");
      if (!institution) return [];
      const credential = clean([e.degree, e.field].filter(Boolean).join(" in "), "education") ?? "";
      const graduation = e.endDate ? `${e.endDate >= today ? "expected " : ""}${formatMonth(e.endDate)}` : undefined;
      const gpa = options.showGpa && e.gpa ? clean(e.gpa, "GPA") : null;
      return [{ institution, credential, ...(graduation ? { graduation } : {}), ...(gpa ? { gpa } : {}) }];
    });

  const links: PortfolioLink[] = source.basics.links.flatMap((l) => {
    const url = webUrl(l.url);
    return url ? [{ kind: linkKind(url), url }] : [];
  });
  if (!links.some((l) => l.kind === "GitHub")) gaps.push("Add your GitHub link");
  if (!links.some((l) => l.kind === "LinkedIn")) gaps.push("Add your LinkedIn link");

  const about = publicAbout(options.about ?? source.basics.summary ?? "", source, gaps);
  if (!about) gaps.push("Add a summary for the About section");

  const current = experience.find((e) => e.dates.endsWith("Present"));
  const school = education[0];
  return {
    name: clean(source.basics.fullName, "your name") ?? "",
    headline: HEADLINE,
    ...(school ? { school: [school.institution, school.graduation].filter(Boolean).join(", ") } : {}),
    ...(about ? { about } : {}),
    ...(current ? { currentRole: [current.title, current.company].filter(Boolean).join(" at ") } : {}),
    experience,
    projects,
    skills,
    education,
    links,
    ...(options.showEmail ? { email: source.basics.email } : {}),
    gaps,
  };
}

/** The summary without sentences that give contact details or say where the person lives. School names may name a city. */
function publicAbout(text: string, source: SourceResume, gaps: string[]): string {
  const { city, postalCode } = source.basics.location;
  const places = [city, postalCode].flatMap((p) => (p?.trim() ? [new RegExp(`\\b${escapeRe(p.trim())}\\b`, "i")] : []));
  const sentences = oneLine(text).split(/(?<=[.!?])\s+/).filter(Boolean);
  const kept = sentences.filter((sentence) => {
    const withoutSchools = source.education.reduce((s, e) => (e.institution ? s.split(e.institution).join(" ") : s), sentence);
    return !hasContact(sentence) && !places.some((re) => re.test(withoutSchools));
  });
  if (kept.length < sentences.length) gaps.push("Left out a sentence of your summary that has contact details or where you live");
  return kept.join(" ");
}

// ---------- HTML ----------

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (v: string): string => v.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

const CSS = `:root{color-scheme:light dark;--bg:#fff;--fg:#18181b;--muted:#63636b;--line:#e4e4e7;--chip:#f4f4f5;--accent:#1d4ed8}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#ededed;--muted:#a1a1aa;--line:#27272a;--chip:#18181b;--accent:#93b4ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:46rem;margin:0 auto;padding:2.5rem 1.25rem}h1{margin:0;font-size:2rem;line-height:1.2}
h2{margin:2.5rem 0 1rem;font-size:.8rem;text-transform:uppercase;letter-spacing:.1em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:.4rem}
h3{margin:1.25rem 0 0;font-size:1.05rem}p{margin:.35rem 0}ul{margin:.4rem 0;padding-left:1.2rem}.muted{color:var(--muted)}a{color:var(--accent)}
.chips{display:flex;flex-wrap:wrap;gap:.4rem;padding:0;list-style:none}.chips li{background:var(--chip);border:1px solid var(--line);border-radius:999px;padding:0 .65rem;font-size:.85rem}
.contact{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;margin-top:.75rem}summary{cursor:pointer;color:var(--accent)}`;

const anchor = (url: string, label: string) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
const list = (items: string[]) => (items.length > 0 ? `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>` : "");
const chips = (items: string[]) => (items.length > 0 ? `<ul class="chips">${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>` : "");
const section = (title: string, body: string) => (body ? `<section><h2>${title}</h2>${body}</section>` : "");

/** One self-contained file: inline CSS, no scripts, no external requests. Every value is escaped. */
export function renderPortfolioHtml(p: Portfolio): string {
  const contact = [
    ...p.links.map((l) => anchor(l.url, l.kind)),
    ...(p.email ? [`<details><summary>Contact me</summary><a href="mailto:${escapeHtml(encodeURIComponent(p.email).replace("%40", "@"))}">${escapeHtml(p.email)}</a></details>`] : []),
  ].join("");
  const experience = p.experience
    .map((e) => `<h3>${escapeHtml([e.title, e.company].filter(Boolean).join(" · "))}</h3><p class="muted">${escapeHtml(e.dates)}</p>${list(e.bullets)}`)
    .join("");
  const projects = p.projects
    .map((x) => `<h3>${x.url ? anchor(x.url, x.name) : escapeHtml(x.name)}</h3>${chips(x.tech)}${list(x.bullets)}`)
    .join("");
  const skills = p.skills.map((s) => `<h3>${escapeHtml(s.name)}</h3>${chips(s.keywords)}`).join("");
  const education = p.education
    .map((e) => `<h3>${escapeHtml(e.institution)}</h3><p class="muted">${escapeHtml([e.credential, e.graduation, e.gpa ? `GPA ${e.gpa}` : ""].filter(Boolean).join(" · "))}</p>`)
    .join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${p.name} · ${p.headline}`)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header><h1>${escapeHtml(p.name)}</h1><p>${escapeHtml([p.headline, p.school].filter(Boolean).join(" · "))}</p>${contact ? `<div class="contact">${contact}</div>` : ""}</header>
${[
    section("About", p.about ? `<p>${escapeHtml(p.about)}</p>` : ""),
    section("Experience", experience),
    section("Projects", projects),
    section("Skills", skills),
    section("Education", education),
  ]
    .filter(Boolean)
    .join("\n")}
</main>
</body>
</html>
`;
}

// ---------- README ----------

/** GitHub renders inline HTML and markdown: both are neutralised. */
export const escapeMarkdown = (v: string): string =>
  v
    .replace(/[\\`*_[\]#|~]/g, "\\$&")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/^([-+=])/, "\\$1")
    .replace(/^(\d+)([.)])/, "$1\\$2");

const mdUrl = (url: string) => url.replace(/\(/g, "%28").replace(/\)/g, "%29");

export function techBadge(tech: string): string {
  const message = encodeURIComponent(tech.replace(/-/g, "--").replace(/_/g, "__")).replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `![${escapeMarkdown(tech)}](https://img.shields.io/badge/${message}-555555)`;
}

const MAX_README_PROJECTS = 4;

/** Never includes the email address: reach-out is LinkedIn and GitHub from the profile's links. */
export function renderReadme(p: Portfolio): string {
  const out: string[] = [`# ${escapeMarkdown(p.name)}`, `**${escapeMarkdown([p.headline, p.school].filter(Boolean).join(" · "))}**`];
  if (p.about) out.push(escapeMarkdown(p.about));
  if (p.currentRole) out.push(`Currently: ${escapeMarkdown(p.currentRole)}`);
  if (p.projects.length > 0) {
    out.push("## Projects");
    for (const x of p.projects.slice(0, MAX_README_PROJECTS)) {
      out.push(`### ${x.url ? `[${escapeMarkdown(x.name)}](${mdUrl(x.url)})` : escapeMarkdown(x.name)}`);
      if (x.tech.length > 0) out.push(x.tech.map(techBadge).join(" "));
      if (x.bullets.length > 0) out.push(x.bullets.map((b) => `- ${escapeMarkdown(b)}`).join("\n"));
    }
  }
  if (p.skills.length > 0) {
    out.push("## Skills", p.skills.map((s) => `- **${escapeMarkdown(s.name)}:** ${s.keywords.map(escapeMarkdown).join(", ")}`).join("\n"));
  }
  const reach = p.links.filter((l) => l.kind !== "Website");
  if (reach.length > 0) out.push("## Reach me", reach.map((l) => `- [${l.kind}](${mdUrl(l.url)})`).join("\n"));
  return `${out.join("\n\n")}\n`;
}

/** Where on /profile a gap is fixed. Projects and their facts live on Experience; links and the summary on Basics. */
export function gapHref(gap: string): "/profile?tab=basics" | "/profile?tab=experience" {
  return /GitHub link|LinkedIn link|summary/i.test(gap) ? "/profile?tab=basics" : "/profile?tab=experience";
}
