/** VAPID keys for Web Push. Optional: without all three, push is off. Read by the web app and the worker. */
import { z } from "zod";

const schema = z.object({
  VAPID_PUBLIC_KEY: z.string().trim().regex(/^[A-Za-z0-9_-]{87}$/),
  VAPID_PRIVATE_KEY: z.string().trim().regex(/^[A-Za-z0-9_-]{43}$/),
  VAPID_SUBJECT: z.string().trim().regex(/^mailto:[^\s<>@]+@[^\s<>@]+$/),
});

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export type PushEnv = { vapid: VapidConfig } | { vapid: null; problem: string | null };

/** Never throws: a typo switches push off instead of stopping the app. `problem` names variables, never values. */
export function loadPushEnv(source: Record<string, string | undefined> = process.env): PushEnv {
  const names = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const;
  if (names.every((n) => !source[n]?.trim())) return { vapid: null, problem: null };
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const bad = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    return { vapid: null, problem: `Missing or malformed: ${bad.join(", ")}` };
  }
  const v = parsed.data;
  return { vapid: { publicKey: v.VAPID_PUBLIC_KEY, privateKey: v.VAPID_PRIVATE_KEY, subject: v.VAPID_SUBJECT } };
}
