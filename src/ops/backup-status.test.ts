import { describe, expect, it } from "vitest";
import { checkBackupStatus } from "./backup-status";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const status = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ time: "2026-12-23T04:20:00Z", ok: true, code: "", size: 10, lastSuccess: "2026-12-23T04:20:00Z", ...over });

describe("checkBackupStatus", () => {
  it("passes a recent good backup", () => {
    expect(checkBackupStatus(status(), NOW).ok).toBe(true);
  });

  it("warns when there is no status, or it is unreadable", () => {
    expect(checkBackupStatus(null, NOW).ok).toBe(false);
    expect(checkBackupStatus("{", NOW).ok).toBe(false);
    expect(checkBackupStatus("{}", NOW).ok).toBe(false);
  });

  it("warns when the last good backup is 36 hours old", () => {
    const old = checkBackupStatus(status({ lastSuccess: "2026-12-22T00:00:00Z" }), NOW);
    expect(old).toMatchObject({ ok: false, message: "last good backup is 36 hours old" });
  });

  it("reports a failed run and a failed later step", () => {
    expect(checkBackupStatus(status({ ok: false, code: "DUMP_FAILED" }), NOW).message).toContain("DUMP_FAILED");
    expect(checkBackupStatus(status({ code: "REMOTE_FAILED" }), NOW).message).toContain("REMOTE_FAILED");
    expect(checkBackupStatus(status({ ok: false, code: "NO_POSTGRES", lastSuccess: "" }), NOW).message).toContain(
      "no backup has succeeded",
    );
  });
});
