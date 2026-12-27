/**
 * Technology and keyword vocabulary for tailored resumes. Pure. A term is "supported" only by the candidate's own data:
 * it appears there, or something there clearly implies it (GitHub Actions implies CI/CD). The job posting never counts.
 */

export interface Term {
  name: string;
  /** Other spellings. */
  aliases?: readonly string[];
  /** Terms or words that make this one true when the candidate has them. */
  impliedBy?: readonly string[];
  /** Match only with this capitalisation (words that are also English). */
  caseSensitive?: boolean;
}

const plain = (...names: string[]): Term[] => names.map((name) => ({ name }));
const exact = (...names: string[]): Term[] => names.map((name) => ({ name, caseSensitive: true }));

export const TERMS: readonly Term[] = [
  ...plain(
    "TypeScript", "Python", "C++", "C#", "PHP", "Kotlin", "Scala", "HTML", "CSS", "Apex", "SOQL", "Bash", "MATLAB",
    "React Native", "Angular", "Vue", "Svelte", "Django", "Flask", "FastAPI", "Laravel", "jQuery", "Tailwind",
    "Docker", "Kubernetes", "Terraform", "Ansible", "AWS", "Azure", "Lambda", "Heroku", "Vercel", "Firebase",
    "MySQL", "SQLite", "MongoDB", "Redis", "DynamoDB", "Elasticsearch", "Snowflake", "Kafka", "RabbitMQ",
    "GraphQL", "gRPC", "Playwright", "Selenium", "Cypress", "Vitest", "JUnit", "pytest", "Jenkins", "CircleCI",
    "GitHub Actions", "GitLab CI", "GitHub", "GitLab", "Jira", "Figma", "Linux", "Nginx", "Salesforce",
    "TensorFlow", "PyTorch", "scikit-learn", "pandas", "NumPy", "Hadoop", "Grafana", "Prometheus", "Datadog",
    "BullMQ", "Drizzle", "Prisma", "WebSockets", "OAuth", "Tableau", "Power BI",
  ),
  ...exact("Java", "Swift", "Rust", "Ruby", "React", "Jest", "Spring Boot", "Express", "Git", "SAML"),
  { name: "JavaScript", impliedBy: ["TypeScript"] },
  { name: "Go", aliases: ["Golang"], caseSensitive: true },
  { name: "Node.js", aliases: ["NodeJS"] },
  { name: "Next.js", aliases: ["NextJS"] },
  { name: ".NET", aliases: ["ASP.NET"] },
  { name: "Ruby on Rails", aliases: ["Rails"], caseSensitive: true },
  { name: "PostgreSQL", aliases: ["Postgres"] },
  { name: "Google Cloud", aliases: ["GCP"] },
  { name: "Lightning Web Components", aliases: ["LWC"] },
  { name: "Spring", caseSensitive: true, impliedBy: ["Spring Boot"] },
  { name: "SQL", impliedBy: ["PostgreSQL", "MySQL", "SQLite", "SOQL", "Snowflake"] },
  { name: "NoSQL", impliedBy: ["MongoDB", "DynamoDB"] },
  { name: "relational databases", aliases: ["relational database"], impliedBy: ["PostgreSQL", "MySQL", "SQLite"] },
  { name: "CI/CD", aliases: ["CI / CD", "continuous integration", "continuous delivery"], impliedBy: ["GitHub Actions", "GitLab CI", "Jenkins", "CircleCI"] },
  { name: "REST APIs", aliases: ["REST API", "RESTful APIs", "RESTful API", "RESTful"] },
  { name: "cloud", impliedBy: ["AWS", "Azure", "Google Cloud"] },
  { name: "containerization", aliases: ["containers", "containerized"], impliedBy: ["Docker", "Kubernetes"] },
  { name: "version control", impliedBy: ["Git", "GitHub", "GitLab"] },
  { name: "test automation", aliases: ["automated testing", "automated tests"], impliedBy: ["Playwright", "Selenium", "Cypress"] },
  { name: "end-to-end testing", aliases: ["end-to-end tests", "E2E"], impliedBy: ["Playwright", "Selenium", "Cypress"] },
  { name: "unit testing", aliases: ["unit tests"], impliedBy: ["Jest", "Vitest", "JUnit", "pytest"] },
  { name: "microservices", aliases: ["microservice"] },
  { name: "machine learning", impliedBy: ["TensorFlow", "PyTorch", "scikit-learn"] },
  { name: "Agile", aliases: ["Scrum"] },
  { name: "object-oriented programming", aliases: ["OOP", "object oriented"] },
  { name: "distributed systems" },
  ...exact("C", "R"),
];

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * ASCII hyphens and spaces for their Unicode look-alikes, so the model's typography cannot make a word look new.
 * Em dashes separate words, so they get spaces around them.
 */
export function normalizeText(text: string): string {
  return text
    .replace(/\u00ad/g, "")
    .replace(/[\u2014\u2015]/g, " - ")
    .replace(/[\u2010-\u2013\u2212]/g, "-")
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/\u00d7/g, "x");
}

/** Names that are also English words or letters: only the capitalised, standalone form is the technology. */
const AMBIGUOUS = new Map(["Go", "R", "C", "Swift", "Rust", "Ruby", "Express", "Spring", "Rails"].map((n) => [n.toLowerCase(), n]));
/** Hyphen endings that make an ordinary phrase (go-live, Go-to-market, C-suite, C-level), not the technology. */
const IDIOM = "(?:live|to|ahead|getter|forward|between|suite|level)(?![A-Za-z])";

function containsAmbiguous(text: string, name: string): boolean {
  // A line holding nothing else is a skill or technology entry, where any capitalisation is the candidate's claim.
  if (new RegExp(`^[ \\t]*${name}[ \\t]*$`, "im").test(text)) return true;
  return new RegExp(`(?<![A-Za-z0-9+#&_'’.]|[a-z]-|Series )${name}(?![A-Za-z0-9+#&_]|[.'’][A-Za-z0-9]|-(?:${IDIOM}))`).test(text);
}

/** Whole-word containment that keeps C, C++, C# and Node.js apart. */
export function containsWord(text: string, word: string, caseSensitive = false): boolean {
  const hay = normalizeText(text);
  const needle = normalizeText(word);
  const ambiguous = AMBIGUOUS.get(needle.toLowerCase());
  if (ambiguous) return containsAmbiguous(hay, ambiguous);
  return new RegExp(`(?<![A-Za-z0-9+#])${escapeRe(needle)}(?![A-Za-z0-9+#])`, caseSensitive ? "" : "i").test(hay);
}

export function mentions(text: string, term: Term): boolean {
  return [term.name, ...(term.aliases ?? [])].some((w) => containsWord(text, w, term.caseSensitive === true));
}

export function termsIn(text: string): Term[] {
  return TERMS.filter((t) => mentions(text, t));
}

/** The vocabulary entry a skill keyword names, if any. */
export function findTerm(keyword: string): Term | undefined {
  const k = keyword.trim().toLowerCase();
  return TERMS.find((t) => [t.name, ...(t.aliases ?? [])].some((w) => w.toLowerCase() === k));
}

/** The employer's own name is not a keyword to aim at, even when it is also a product ("Salesforce"). */
export function isCompanyName(keyword: string, company: string): boolean {
  const plainName = (v: string) => normalizeText(v).toLowerCase().replace(/[^a-z0-9+#]+/g, " ").trim().replace(/( (inc|llc|ltd|corp|corporation|co|company))+$/, "");
  const name = plainName(company);
  return name !== "" && [keyword, ...(findTerm(keyword)?.aliases ?? [])].some((w) => plainName(w) === name);
}

export function isSupported(term: Term, sourceText: string): boolean {
  // Source data is the candidate's own typing, so capitalisation does not matter there.
  const has = (t: Term) => [t.name, ...(t.aliases ?? [])].some((w) => containsWord(sourceText, w));
  if (has(term)) return true;
  return (term.impliedBy ?? []).some((name) => {
    const other = findTerm(name);
    return other ? has(other) : containsWord(sourceText, name);
  });
}
