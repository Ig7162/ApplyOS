import { describe, expect, it } from "vitest";
import { outreachSendJobId } from "@/queue/enqueue";
import { decideOutreachReconcile, type ReconcileOutreachRow } from "./reconcile-outreach";

const now = new Date("2026-12-20T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const config = { sendDelayMs: 30_000, sendingTimeoutMs: 600_000 };

const row = (over: Partial<ReconcileOutreachRow>): ReconcileOutreachRow => ({
  id: "d1",
  status: "APPROVED",
  contentVersion: 2,
  approvedAt: ago(10 * 60_000),
  sendingStartedAt: null,
  hasJob: false,
  ...over,
});

describe("decideOutreachReconcile", () => {
  it("fails a draft stuck in SENDING past the timeout", () => {
    expect(decideOutreachReconcile([row({ status: "SENDING", sendingStartedAt: ago(11 * 60_000), hasJob: true })], now, config)).toEqual([
      { kind: "FAIL_STUCK_SEND", id: "d1" },
    ]);
  });

  it("leaves a recent SENDING draft alone", () => {
    expect(decideOutreachReconcile([row({ status: "SENDING", sendingStartedAt: ago(60_000), hasJob: true })], now, config)).toEqual([]);
  });

  it("re-enqueues an approved email whose job is gone, for its current version", () => {
    expect(decideOutreachReconcile([row({})], now, config)).toEqual([{ kind: "REENQUEUE", id: "d1", version: 2 }]);
  });

  it("does nothing while the job exists or the undo window and grace are still running", () => {
    expect(decideOutreachReconcile([row({ hasJob: true })], now, config)).toEqual([]);
    expect(decideOutreachReconcile([row({ approvedAt: ago(60_000) })], now, config)).toEqual([]);
  });

  it("stops re-enqueueing very old approvals", () => {
    expect(decideOutreachReconcile([row({ approvedAt: ago(25 * 60 * 60_000) })], now, config)).toEqual([]);
  });
});

describe("outreachSendJobId", () => {
  it("is stable per (draft, version) and has no colon", () => {
    expect(outreachSendJobId("abc", 3)).toBe("abc-v3");
    expect(outreachSendJobId("abc", 3)).not.toContain(":");
  });
});
