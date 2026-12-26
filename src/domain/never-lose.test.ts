import { describe, expect, it } from "vitest";
import { decideReturn, nextWaiting, type WaitingFor } from "./auto-return";
import { endingOf, type EndingInput } from "./ending";

const waiting: WaitingFor = { v: 1, parkedAt: "2026-12-25T10:00:00Z", asked: [{ label: "Team", readyThen: false }, { label: "Color", readyThen: false }], returned: [], refused: [], wall: false };
const states = [{ label: "Team", ready: true, fresh: true }, { label: "Color", ready: true, fresh: false }];
const ok: Parameters<typeof decideReturn>[0] = { waiting, states, submitOnRecord: false, postingClosed: false, returnsToday: 0 };

describe("decideReturn", () => {
  it.each([
    ["all answered, one of them new", {}, null],
    ["Submit on record", { submitOnRecord: true }, "submit"],
    ["a sign-in or CAPTCHA wall", { waiting: { ...waiting, wall: true } }, "wall"],
    ["a closed posting", { postingClosed: true }, "closed"],
    ["nothing was asked (ready to submit)", { waiting: { ...waiting, asked: [] } }, "nothing_asked"],
    ["one still open", { states: [states[0]!, { label: "Color", ready: false, fresh: false }] }, "open"],
    ["nothing new since the last attempt", { states: states.map((s) => ({ ...s, fresh: false })) }, "nothing_new"],
    ["the site refused an answer before", { waiting: { ...waiting, refused: ["Team"] } }, "refused"],
    ["four returns today", { returnsToday: 4 }, "limit"],
  ] as const)("%s", (_name, over, why) => {
    expect(decideReturn({ ...ok, ...(over as Partial<typeof ok>) })).toEqual(why === null ? { go: true } : { go: false, why });
  });

  it("refuses a question that came back after it was answered", () => {
    const next = nextWaiting({ previous: { ...waiting, returned: ["Team"] }, asked: [{ label: "Team", readyThen: true }], wall: false, now: new Date() });
    expect(next).toMatchObject({ newlyRefused: ["Team"], waiting: { refused: ["Team"], returned: [] } });
  });
});

describe("endingOf", () => {
  const parked: EndingInput = { status: "FAILED", failureCode: "PREPARED" };
  it.each([
    [{ ...parked, reason: "FINAL_REVIEW" }, "CHECK"],
    [{ ...parked, reason: "FINAL_REVIEW", proven: true }, "READY"],
    [{ ...parked, reason: "UNKNOWN_FIELD", needs: 2 }, "ANSWER"],
    [{ ...parked, reason: "LOGIN_REQUIRED" }, "SIGN_IN"],
    [{ ...parked, reason: "CAPTCHA" }, "SIGN_IN"],
    [{ ...parked, reason: "WORKDAY_ACCOUNT" }, "SIGN_IN"],
    [{ ...parked, reason: "UNKNOWN_FIELD", blocked: true }, "CANT"],
    [{ ...parked, reason: "FINAL_REVIEW", postingClosed: true }, "CANT"],
    [{ status: "FAILED", failureCode: "SUBMIT_UNKNOWN" }, "CANT"],
    [{ status: "FAILED", failureCode: "NETWORK_ERROR" }, "CANT"],
    [{ status: "AWAITING_HUMAN", reason: "FINAL_REVIEW" }, "CHECK"],
    [{ status: "AWAITING_HUMAN", reason: "FINAL_REVIEW", proven: true }, "READY"],
    [{ status: "FAILED", failureCode: "CANCELLED" }, null],
    [{ status: "SUBMITTED" }, null],
    [{ status: "RUNNING", autoReturn: true }, null],
  ] as const)("%j -> %s", (input, ending) => {
    expect(endingOf(input)?.ending ?? null).toBe(ending);
  });
});
