import { describe, expect, it } from "vitest";
import {
  buildDiagnosticsBundle,
  DIAGNOSTICS_MAX_BYTES,
  filterLogLines,
  formatLogLine,
  isSensitive,
  sanitizeLine,
  type DiagnosticsInput,
} from "./diagnostics-bundle";

const APP = "11111111-2222-3333-4444-555555555555";
const line = (extra: Record<string, unknown>) =>
  JSON.stringify({ level: 30, time: 1797962169852, pid: 1, hostname: "abc", build: "20261222T000000Z", applicationId: APP, msg: "greenhouse.field", ...extra });

describe("sanitizer", () => {
  it.each([
    "contact jane.doe+x@example.co.uk today",
    "phone (910) 555-1234",
    "phone 9105551234",
    "call +44 20 7946 0958",
    "Authorization: Bearer abc.def",
    "Cookie: a=b",
    "set-cookie=better-auth.session_token=abc123",
    "vnc_token_hash=deadbeef",
    "applyos.token.abc",
    "GROQ_API_KEY=gsk_abcdefghijklmnop",
    "key sk-ant-abcdefghijklmnop",
    "postgres://applyos:hunter2@postgres:5432/applyos",
    "value 0123456789abcdef0123456789abcdef",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln",
  ])("drops %s", (text) => {
    expect(sanitizeLine(text)).toBeNull();
  });

  it.each([
    `run ${APP} failed`,
    "2026-12-22T17:00:00.000Z INFO greenhouse.field label=Phone outcome=FILLED",
    "egress proxy could not reach the job site (HTTP 503)",
    "INFO agent.step n=12 page_state=form",
  ])("keeps %s", (text) => {
    expect(isSensitive(text)).toBe(false);
  });
});

describe("worker log filtering", () => {
  it("keeps only allowed fields of this application's lines", () => {
    const out = formatLogLine(
      line({ label: "First name", outcome: "FILLED", value: "Jane", optionsSample: ["x"], err: { type: "TimeoutError", message: 'fill("Jane")' } }),
      APP,
    );
    expect(out).toContain("label=First name outcome=FILLED errType=TimeoutError");
    expect(out).not.toContain("Jane");
    expect(out).toContain("2026-");
  });

  it("keeps why there is or is not a picture of the form", () => {
    expect(formatLogLine(line({ event: "proof.picture", outcome: "COVER_MISSING" }), APP)).toContain("event=proof.picture outcome=COVER_MISSING");
  });

  it("drops other applications, non-JSON and sensitive lines, and keeps the newest", () => {
    const text = [
      "plain text " + APP,
      line({ applicationId: "other", label: APP }),
      line({ label: "mail me a@b.com" }),
      line({ label: "one" }),
      line({ label: "two" }),
    ].join("\n");
    const out = filterLogLines(text, APP, 1);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("label=two");
  });
});

describe("bundle", () => {
  const input: DiagnosticsInput = {
    applicationId: APP,
    generatedAt: new Date("2026-12-22T17:00:00Z"),
    build: "b1",
    status: "FAILED",
    attempt: 2,
    failureCode: "NETWORK_ERROR",
    failureReason: "could not reach; contact a@b.com",
    createdAt: new Date("2026-12-22T16:00:00Z"),
    updatedAt: new Date("2026-12-22T16:30:00Z"),
    events: [{ at: new Date("2026-12-22T16:00:00Z"), from: null, to: "QUEUED", actor: "USER" }],
    counts: { filled: 1, ai: 0, needsYou: 1, skipped: 0 },
    fields: [{ label: "Why us?", outcome: "NEEDS_YOU", required: true }],
    logLines: ["ok line", "bad a@b.com"],
  };

  it("includes the run and removes sensitive text", () => {
    const text = buildDiagnosticsBundle(input);
    expect(text).toContain("failure: NETWORK_ERROR - [removed: looked sensitive]");
    expect(text).toContain("[NEEDS_YOU] required Why us?");
    expect(text).toContain("ok line");
    expect(text).not.toContain("a@b.com");
  });

  it("stays under the cap, keeping the newest log lines", () => {
    const logLines = Array.from({ length: 150 }, (_, i) => `line ${i} ${"word ".repeat(110)}`);
    const text = buildDiagnosticsBundle({ ...input, logLines });
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(DIAGNOSTICS_MAX_BYTES);
    expect(text).toContain("line 149 ");
    expect(text).not.toContain("line 0 ");
  });

  it("says when logs are unavailable", () => {
    expect(buildDiagnosticsBundle({ ...input, logLines: null })).toContain("worker log: unavailable");
    expect(buildDiagnosticsBundle({ ...input, logLines: null, logError: "NO_WORKER" })).toContain("worker log: unavailable (NO_WORKER)");
  });
});

describe("why an action failed", () => {
  const id = "3f0f3c3e-6a4e-4c2e-9a53-0d9f6f6f6a11";
  const line = (extra: object) => JSON.stringify({ applicationId: id, level: 30, ...extra });
  it("keeps the cause code, and the scrubbed wording of a control that would not take a click", () => {
    const out = formatLogLine(line({ msg: "generic.click_failed", code: "TIMEOUT", cause: "COVERED_COOKIE", text: "Continue as jane@example.com" }), id);
    expect(out).toContain("cause=COVERED_COOKIE");
    expect(out).toContain("text=Continue");
    expect(out).not.toContain("jane@");
  });
  it("leaves any other line's text out", () => {
    expect(formatLogLine(line({ msg: "generic.field", text: "12 Quimby Lane" }), id)).not.toContain("Quimby");
  });
});
