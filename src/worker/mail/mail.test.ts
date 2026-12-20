import nodemailer from "nodemailer";
import { describe, expect, it, vi } from "vitest";
import { loadWorkerEnv, smtpUrlUsesTls } from "../env";
import { describeMailError } from "./describe-error";
import { createNodemailerMailer } from "./mailer";

describe("describeMailError", () => {
  it("uses only response and error codes, never the provider's message", () => {
    const rejected = Object.assign(new Error("550 5.1.1 <pat@example.com>: Recipient address rejected"), { responseCode: 550 });
    const text = describeMailError(rejected);
    expect(text).toBe("Rejected by the mail server (SMTP 550).");
    expect(text).not.toContain("pat@example.com");
  });

  it("separates temporary refusals, unreachable servers and unknown delivery", () => {
    expect(describeMailError(Object.assign(new Error("x"), { responseCode: 451 }))).toMatch(/Temporarily refused/);
    expect(describeMailError(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toMatch(/nothing was sent/);
    expect(describeMailError(Object.assign(new Error("x"), { code: "ETIMEDOUT" }))).toMatch(/may or may not/);
    expect(describeMailError(Object.assign(new Error("x"), { code: "EAUTH" }))).toMatch(/credentials/);
    expect(describeMailError("weird")).toBe("Sending failed unexpectedly.");
  });
});

describe("createNodemailerMailer", () => {
  it("renders a plain-text message with our From, the user's Reply-To and a fixed Message-ID", async () => {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const spy = vi.spyOn(transport, "sendMail");
    await createNodemailerMailer(transport).send({
      from: { name: "Dev User", address: "outreach@example.com" },
      replyTo: "dev@user.test",
      to: "pat@example.com",
      bcc: "dev@user.test",
      subject: "Interested in the role",
      text: "Hi Pat,\n\nHello.",
      messageId: "<draft.v1@example.com>",
    });
    const info = (await spy.mock.results[0]?.value) as { message: string };
    const sent = JSON.parse(info.message) as Record<string, unknown>;
    expect(sent.from).toMatchObject({ name: "Dev User", address: "outreach@example.com" });
    expect(sent.replyTo).toMatchObject([{ address: "dev@user.test" }]);
    expect(sent.to).toMatchObject([{ address: "pat@example.com" }]);
    expect(sent.messageId).toBe("<draft.v1@example.com>");
    expect(sent.subject).toBe("Interested in the role");
    expect(sent.text).toBe("Hi Pat,\n\nHello.");
    expect(sent.html).toBeUndefined();
  });
});

describe("worker mail env", () => {
  const base = {
    NODE_ENV: "development" as const,
    DATABASE_URL: "postgres://a:b@localhost:5432/x",
    REDIS_URL: "redis://localhost:6379",
    RUNNER_SECRET_KEY: "x".repeat(32),
  };

  it("detects TLS", () => {
    expect(smtpUrlUsesTls("smtps://u:p@smtp.example.com:465")).toBe(true);
    expect(smtpUrlUsesTls("smtp://smtp.example.com:587?requireTLS=true")).toBe(true);
    expect(smtpUrlUsesTls("smtp://smtp.example.com:25")).toBe(false);
  });

  // Production also requires the Docker socket proxy and the egress proxy (see src/worker/env.ts).
  const prod = { NODE_ENV: "production" as const, DOCKER_HOST: "tcp://docker-proxy:2375", RUNNER_EGRESS_PROXY: "http://egress-proxy:3128" };

  it("allows plain smtp in development, refuses it in production", () => {
    expect(() => loadWorkerEnv({ ...base, MAIL_SMTP_URL: "smtp://localhost:1025" })).not.toThrow();
    expect(() =>
      loadWorkerEnv({ ...base, ...prod, MAIL_SMTP_URL: "smtp://mail.example.com:25", MAIL_FROM_ADDRESS: "a@example.com" }),
    ).toThrow(/TLS/);
  });

  it("requires an explicit From address in production", () => {
    expect(() =>
      loadWorkerEnv({ ...base, ...prod, MAIL_SMTP_URL: "smtps://u:p@mail.example.com:465" }),
    ).toThrow(/MAIL_FROM_ADDRESS/);
  });
});
