import nodemailer, { type Transporter } from "nodemailer";
import type { Redis } from "ioredis";
import { z } from "zod";
import { appPasswordSchema } from "@/db/mail-connections";
import { resetLink, resetMailText } from "@/domain/reset-link";
import { logger } from "./logger";

/**
 * "Forgot password?" mail, through the Gmail account of the person who runs the server. Its settings are its own and can
 * send nothing else: outreach mail has separate settings and separate code.
 */

export interface ResetMailAccount {
  address: string;
  password: string;
}

const accountSchema = z.object({ address: z.string().trim().toLowerCase().email().max(254), password: appPasswordSchema });

/** Null when it is not set up, or when what is set cannot be a Gmail address with an app password. */
export function loadResetMail(source: Record<string, string | undefined> = process.env): ResetMailAccount | null {
  const parsed = accountSchema.safeParse({ address: source.RESET_MAIL_GMAIL_ADDRESS, password: source.RESET_MAIL_APP_PASSWORD });
  return parsed.success ? parsed.data : null;
}

export const RESET_PER_ACCOUNT_PER_HOUR = 3;
/** For the whole server, well under what Gmail lets one account send. */
export const RESET_PER_DAY = 100;

/** Counts this mail. False over a limit, or when it cannot be counted. */
export async function reserveResetMail(redis: Pick<Redis, "incr" | "expire">, userId: string, now = new Date()): Promise<boolean> {
  const limits = [
    { key: `applyos:reset-mail:${userId}`, max: RESET_PER_ACCOUNT_PER_HOUR, ttl: 60 * 60 },
    { key: `applyos:reset-mail:day:${now.toISOString().slice(0, 10)}`, max: RESET_PER_DAY, ttl: 2 * 24 * 60 * 60 },
  ];
  try {
    for (const { key, max, ttl } of limits) {
      const n = await redis.incr(key);
      if (n === 1) await redis.expire(key, ttl);
      if (n > max) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Google's own server, over TLS only. The password is never logged. */
export function gmailTransport(account: ResetMailAccount): Transporter {
  return nodemailer.createTransport({
    host: "smtp.gmail.com", port: 465, secure: true, auth: { user: account.address, pass: account.password },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
  });
}

export interface ResetRequest {
  userId: string;
  email: string;
  token: string;
}

/**
 * Sends one reset mail and never throws: the person asking gets the same answer whatever happened. Logs an outcome and an
 * error code, never the address, the link or what the mail server said.
 */
export async function sendResetMail(
  deps: { account: ResetMailAccount; transport: Pick<Transporter, "sendMail">; redis: Pick<Redis, "incr" | "expire">; baseURL: string },
  request: ResetRequest,
): Promise<"sent" | "limited" | "failed"> {
  if (!(await reserveResetMail(deps.redis, request.userId))) {
    logger.warn({ outcome: "limited" }, "reset mail");
    return "limited";
  }
  try {
    await deps.transport.sendMail({
      from: { name: "ApplyOS", address: deps.account.address },
      to: { name: "", address: request.email },
      subject: "Choose a new ApplyOS password",
      text: resetMailText(resetLink(deps.baseURL, request.token)),
    });
    logger.info({ outcome: "sent" }, "reset mail");
    return "sent";
  } catch (err) {
    const { code, responseCode } = (err ?? {}) as { code?: unknown; responseCode?: unknown };
    logger.error({ outcome: "failed", code: typeof code === "string" ? code : undefined, responseCode: typeof responseCode === "number" ? responseCode : undefined }, "reset mail");
    return "failed";
  }
}
