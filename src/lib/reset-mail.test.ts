import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "./logger";
import { loadResetMail, RESET_PER_ACCOUNT_PER_HOUR, RESET_PER_DAY, sendResetMail } from "./reset-mail";

// Nothing here reaches a mail server: the transport only builds the message.

const account = { address: "owner@gmail.com", password: "abcdefghijklmnop" };
const request = { userId: "u1", email: "tester@example.com", token: "tok3n" };

function counters() {
  const counts = new Map<string, number>();
  return { counts, incr: async (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1).get(k)!, expire: async () => 1 };
}
const deps = (redis = counters()) => {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  return { account, transport, redis, baseURL: "http://localhost:3000", spy: vi.spyOn(transport, "sendMail") };
};
afterEach(() => vi.restoreAllMocks());

describe("reset mail settings", () => {
  it("needs a Gmail address and a whole app password, and never borrows outreach's", () => {
    expect(loadResetMail({})).toBeNull();
    expect(loadResetMail({ MAIL_SMTP_URL: "smtps://a:b@smtp.example.com:465", MAIL_FROM_ADDRESS: "a@b.co" })).toBeNull();
    expect(loadResetMail({ RESET_MAIL_GMAIL_ADDRESS: "owner@gmail.com" })).toBeNull();
    expect(loadResetMail({ RESET_MAIL_GMAIL_ADDRESS: "owner@gmail.com", RESET_MAIL_APP_PASSWORD: "too short" })).toBeNull();
    expect(loadResetMail({ RESET_MAIL_GMAIL_ADDRESS: " Owner@gmail.com ", RESET_MAIL_APP_PASSWORD: "abcd efgh ijkl mnop" })).toEqual(account);
  });
});

describe("sending a reset mail", () => {
  it("goes from the owner's address to the account, with the link", async () => {
    const d = deps();
    expect(await sendResetMail(d, request)).toBe("sent");
    const info = (await d.spy.mock.results[0]?.value) as { message: string };
    const sent = JSON.parse(info.message) as { from: unknown; to: unknown; subject: string; text: string };
    expect(sent.from).toMatchObject({ name: "ApplyOS", address: "owner@gmail.com" });
    expect(sent.to).toMatchObject([{ address: "tester@example.com" }]);
    expect(sent.text).toContain("http://localhost:3000/reset-password#tok3n");
  });

  it("stops at the hourly and daily limits, and when tries cannot be counted", async () => {
    const d = deps();
    for (let i = 0; i < RESET_PER_ACCOUNT_PER_HOUR; i++) expect(await sendResetMail(d, request)).toBe("sent");
    expect(await sendResetMail(d, request)).toBe("limited");
    expect(await sendResetMail(d, { ...request, userId: "u2" })).toBe("sent");

    const full = counters();
    full.counts.set(`applyos:reset-mail:day:${new Date().toISOString().slice(0, 10)}`, RESET_PER_DAY);
    expect(await sendResetMail(deps(full), request)).toBe("limited");
    const down = { ...counters(), incr: async () => Promise.reject(new Error("down")) };
    expect(await sendResetMail(deps(down), request)).toBe("limited");
  });

  it("never throws, and logs no address, link or server message", async () => {
    const lines: unknown[] = [];
    for (const level of ["info", "warn", "error"] as const) vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => void lines.push(args)) as never);
    const d = deps();
    await sendResetMail(d, request);
    d.spy.mockRejectedValueOnce(Object.assign(new Error("535 tester@example.com refused"), { code: "EAUTH", responseCode: 535 }));
    expect(await sendResetMail(d, request)).toBe("failed");
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(lines)).toContain("EAUTH");
    expect(JSON.stringify(lines)).not.toMatch(/tester@|owner@|tok3n|refused|abcdefgh/);
  });
});
