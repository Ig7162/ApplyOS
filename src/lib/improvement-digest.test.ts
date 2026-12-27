import { describe, expect, it } from "vitest";
import { buildImprovementDigest, DIGEST_MAX_BYTES, parseWorkerLog, redact, type DigestInput, type LogRecord } from "./improvement-digest";

const app = (id: string, over: Partial<DigestInput["applications"][number]> = {}) => ({
  id,
  host: "job-boards.greenhouse.io",
  ats: "greenhouse",
  failureCode: null,
  humanReason: null,
  ...over,
});
const field = (applicationId: string, label: string, outcome: string, over: Partial<LogRecord> = {}): LogRecord => ({
  applicationId,
  event: "greenhouse.field",
  label,
  kind: "combobox",
  outcome,
  ...over,
});
const input = (over: Partial<DigestInput> = {}): DigestInput => ({
  generatedAt: new Date("2026-12-23T03:30:00Z"),
  applications: [app("a"), app("b")],
  reports: [],
  logs: [],
  logsRead: true,
  privateTerms: ["Jordan Example", "jordan.example@mail.test"],
  ...over,
});

describe("parseWorkerLog", () => {
  it("keeps only allowlisted events and fields", () => {
    const line = (o: object) => `2026-12-23T03:00:00Z ${JSON.stringify({ applicationId: "a", ...o })}`;
    const records = parseWorkerLog(
      [
        line({ event: "greenhouse.field", label: "School", outcome: "FILLED", value: "SECRET-VALUE", jobUrl: "https://x.test/?t=1", msg: "automation" }),
        line({ event: "resume.swap", label: "nope" }),
        line({ event: "ai.field", outcome: "AI_ERROR", code: "free text with a@b.co" }),
        "not json { at all",
      ].join("\n"),
    );
    expect(records).toEqual([
      { applicationId: "a", event: "greenhouse.field", label: "School", outcome: "FILLED" },
      { applicationId: "a", event: "ai.field", outcome: "AI_ERROR" },
    ]);
  });
});

describe("grouping", () => {
  it("groups by site and issue type, and lists a handoff label only when it recurs", () => {
    const digest = buildImprovementDigest(
      input({
        applications: [app("a"), app("b", { failureCode: "AUTOMATION_ERROR" }), app("c", { humanReason: "LOGIN_REQUIRED", ats: "workday", host: "acme.wd1.myworkdayjobs.com" })],
        reports: [{ applicationId: "a", counts: { filled: 5, ai: 1, needsYou: 2, skipped: 0 } }],
        logs: [
          field("a", "Which team?", "DEGRADED:NO_OPTION", { optionsSample: ["Platform", "Growth"] }),
          field("b", "Which team?", "DEGRADED:NO_OPTION", { optionsSample: ["Platform"] }),
          field("a", "Only once", "NEEDS_HUMAN_MAPPER"),
          field("a", "Start term", "DEGRADED:NOT_STUCK"),
          { applicationId: "b", event: "ai.field", label: "Country", outcome: "AI_ERROR", code: "APPLY_TIMEOUT" },
          { applicationId: "b", event: "agent.fallback" },
        ],
      }),
    );
    expect(digest.empty).toBe(false);
    expect(digest.text).toContain("NO_OPTION | greenhouse job-boards.greenhouse.io | x2 in 2 application(s) | field: Which team? (combobox) | options offered: Platform; Growth");
    expect(digest.text).toContain("RECURRING_HANDOFF | greenhouse job-boards.greenhouse.io | x2 in 2 application(s) | field: Which team?");
    expect(digest.text).not.toMatch(/RECURRING_HANDOFF.*Only once/);
    expect(digest.text).toContain("NOT_STUCK");
    expect(digest.text).toContain("APPLY_TIMEOUT");
    expect(digest.text).toContain("FORM_NOT_FOUND");
    expect(digest.text).toContain("LOGIN_REQUIRED | workday acme.wd1.myworkdayjobs.com");
    expect(digest.text).toContain("greenhouse job-boards.greenhouse.io: AUTOMATION_ERROR x1");
    expect(digest.text).toContain("1 run(s), 5 filled, 1 AI, 2 needed the user");
  });

  it("is empty when nothing went wrong", () => {
    const digest = buildImprovementDigest(input({ applications: [app("a", { failureCode: "CANCELLED" })], logs: [field("a", "School", "FILLED")] }));
    expect(digest).toMatchObject({ empty: true, issues: 0 });
  });
});

describe("privacy", () => {
  it("removes contact details, names, URL queries and tokens from untrusted labels and options", () => {
    const label = "Jordan Example: confirm jordan.example@mail.test or (910) 555-0142 at https://x.test/apply?token=abc123 `rm` @owner github_pat_11ABCDEFG0123456789_abcdef";
    const digest = buildImprovementDigest(
      input({
        applications: [app("a", { host: "evil.test/path?x=1" })],
        logs: [field("a", label, "DEGRADED:NO_OPTION", { optionsSample: ["call +1 910 555 0142", "Jordan"] })],
      }),
    );
    for (const leak of ["Jordan", "jordan.example", "555", "abc123", "?token", "github_pat", "`", "@owner", "x=1"]) expect(digest.text).not.toContain(leak);
    expect(digest.text).toContain("unknown-host");
  });

  it("leaves out self-identification questions and option texts of personal questions", () => {
    const digest = buildImprovementDigest(
      input({
        logs: [
          field("a", "Gender identity", "DEGRADED:NO_OPTION", { optionsSample: ["Woman"] }),
          field("a", "Are you a protected veteran?", "DEGRADED:NOT_STUCK"),
          field("a", "Location (City)", "DEGRADED:NO_OPTION", { optionsSample: ["Wilmington, North Carolina"] }),
          field("a", "Who referred you?", "DEGRADED:NO_OPTION", { optionsSample: ["Sam Staffer"] }),
        ],
      }),
    );
    for (const leak of ["Gender", "veteran", "Woman", "Wilmington", "Staffer"]) expect(digest.text).not.toContain(leak);
    expect(digest.text).toContain("Location (City)");
  });

  it("redacts URL queries and is idempotent", () => {
    const once = redact("see https://a.test/p?email=x#frag and /jobs/1?gh_src=abc now");
    expect(once).toBe("see https://a.test/p and /jobs/1 now");
    expect(redact(once)).toBe(once);
  });
});

it("stays under the size cap", () => {
  const logs = Array.from({ length: 2000 }, (_, i) => field("a", `Question number ${i} ${"é".repeat(80)}`, "DEGRADED:NOT_STUCK"));
  const digest = buildImprovementDigest(input({ logs }), 5000);
  expect(new TextEncoder().encode(digest.text).length).toBeLessThanOrEqual(5000);
  expect(digest.text).toContain("cut at the size limit");
  expect(new TextEncoder().encode(buildImprovementDigest(input({ logs })).text).length).toBeLessThanOrEqual(DIGEST_MAX_BYTES);
});

describe("failure snapshots in the digest", () => {
  const snapshot = (id: string, host: string, text: string) => ({
    id, ats: "greenhouse", host, label: `Team ${id}`, kind: "select", outcome: "DEGRADED:NO_OPTION",
    structure: { tag: "div", children: [{ tag: "label", text }] },
  });
  const base = { generatedAt: new Date("2026-12-24T03:00:00Z"), applications: [], reports: [], logs: [], logsRead: true, privateTerms: ["Zelda Quimby"] };

  it("includes at most ten, cleaned, inside the size cap", () => {
    const many = Array.from({ length: 14 }, (_, i) => snapshot(`s${i}`, `h${i}.example.com`, "Zelda `@team` <b>"));
    const { text } = buildImprovementDigest({ ...base, snapshots: many });
    expect(text.match(/\| snapshot s/g)).toHaveLength(10);
    expect(text).not.toMatch(/Zelda|`|<b>|@team/);
    const small = buildImprovementDigest({ ...base, snapshots: many }, 900).text;
    expect(new TextEncoder().encode(small).length).toBeLessThanOrEqual(900);
    expect(small).toContain("| snapshot s0");
  });
});

describe("answers users marked wrong", () => {
  it("lists wording, route and reason, never a self-ID question", () => {
    const digest = buildImprovementDigest({
      generatedAt: new Date("2026-12-26T00:00:00Z"), applications: [], reports: [], logs: [], logsRead: true, privateTerms: ["Zelda Quimby"],
      corrections: [
        { ats: "greenhouse", host: "job-boards.greenhouse.io", label: "Where did Zelda Quimby study?", route: "rule:school", reason: "MISREAD" },
        { ats: "lever", host: "jobs.lever.co", label: "What is your gender?", route: "rules", reason: "MISREAD" },
      ],
    });
    expect(digest.empty).toBe(false);
    expect(digest.text).toContain("greenhouse job-boards.greenhouse.io | route rule:school | MISREAD | field: Where did (name) study?");
    expect(digest.text).not.toMatch(/gender|Zelda/i);
  });
});
