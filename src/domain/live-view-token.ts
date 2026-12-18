import { createHash, randomBytes } from "node:crypto";

export const LIVE_VIEW_TOKEN_TTL_MS = 300_000;

export function generateLiveViewToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashLiveViewToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function liveViewTokenExpiry(now = new Date()): Date {
  return new Date(now.getTime() + LIVE_VIEW_TOKEN_TTL_MS);
}
