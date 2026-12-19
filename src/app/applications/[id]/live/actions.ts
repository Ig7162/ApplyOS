"use server";

import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary, type LiveSummary } from "@/db/application-queries";
import { issueLiveViewToken } from "@/db/live-view-tokens";
import { sendRunSignal } from "@/queue/enqueue";
import { getRedis } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";

const id = z.string().uuid();
const GATEWAY_URL = process.env.GATEWAY_PUBLIC_URL ?? "ws://localhost:8081";

export type LiveStatus = Pick<LiveSummary, "status" | "failureCode" | "humanActionReason">;

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export async function getLiveStatusAction(applicationId: string): Promise<LiveStatus | null> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(applicationId);
  if (!parsed.success) return null;
  const s = await getOwnedLiveSummary(db, userId, parsed.data);
  return s ? { status: s.status, failureCode: s.failureCode, humanActionReason: s.humanActionReason } : null;
}

export type ViewerTokenResult = { ok: true; url: string; token: string; scope: "VIEW" | "CONTROL" } | { ok: false; error: string };

/** The raw token is returned to the page once and carried in the WebSocket subprotocol, never in a URL. */
export async function issueViewerTokenAction(applicationId: string, scope: "VIEW" | "CONTROL"): Promise<ViewerTokenResult> {
  const { userId } = await verifySession();
  const parsedId = id.safeParse(applicationId);
  const parsedScope = z.enum(["VIEW", "CONTROL"]).safeParse(scope);
  if (!parsedId.success || !parsedScope.success) return { ok: false, error: "Invalid request." };
  try {
    const { token } = await issueLiveViewToken(db, parsedId.data, parsedScope.data, new Date(), userId);
    return { ok: true, url: `${GATEWAY_URL}/live/${parsedId.data}`, token, scope: parsedScope.data };
  } catch {
    return {
      ok: false,
      error: parsedScope.data === "CONTROL" ? "Control is only available while the run is waiting for you." : "This run is not live.",
    };
  }
}

export async function sendRunSignalAction(applicationId: string, kind: "RESUME" | "CANCEL"): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await verifySession();
  const parsedId = id.safeParse(applicationId);
  if (!parsedId.success || (kind !== "RESUME" && kind !== "CANCEL")) return { ok: false, error: "Invalid request." };
  const app = await getOwnedLiveSummary(db, userId, parsedId.data);
  if (!app) return { ok: false, error: "Not found." };
  // RESUME only answers a human wait; CANCEL may stop a live run. (Cancelling a QUEUED run is a direct transition, see the queue UI.)
  const allowed = kind === "RESUME" ? app.status === "AWAITING_HUMAN" : app.status === "AWAITING_HUMAN" || app.status === "RUNNING";
  if (!allowed) {
    return { ok: false, error: "That action isn't available in the current state." };
  }
  await sendRunSignal(getRedis(), app.id, { kind, attempt: app.attemptCount, actor: "USER", userId, at: new Date().toISOString() });
  return { ok: true };
}
