"use server";

import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary, type LiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { isSubmitLocked } from "@/db/submit-lock";
import { CONTROL_LOCKED } from "@/domain/submit-lock";
import { getSubmitState, noButtonMessage, submitOffer } from "@/db/ready";
import { getRunReport } from "@/db/run-reports";
import { requiredLeft, reviewSections } from "@/domain/fill-report";
import { reportKeyring } from "@/lib/report-keyring";
import { issueLiveViewToken } from "@/db/live-view-tokens";
import { enforceCancelFallback, requestRunCancel } from "@/db/run-cancel";
import { sendRunSignal } from "@/queue/enqueue";
import { getRedis } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";

const id = z.string().uuid();
const GATEWAY_URL = process.env.GATEWAY_PUBLIC_URL ?? "ws://localhost:8081";

export type LiveStatus = Pick<LiveSummary, "status" | "failureCode" | "humanActionReason" | "humanActionDetail"> & {
  /** A cancel was asked for and the run has not ended yet. */
  cancelRequested?: boolean;
  /** Required fields still open, while waiting for the user. Null when unknown. */
  requiredLeft?: number | null;
  /** Set at the final review when ApplyOS has no Submit button to press: the user presses it in the browser. */
  submitBlocked?: string | null;
  /** At the final review: the filled form passed the proof check. */
  proven?: boolean;
  /** At the final review: ApplyOS can press Submit for the user right now. */
  canSubmit?: boolean;
  /** The submit lock is on: watching only, nothing is sent (domain/submit-lock.ts). */
  submitLocked?: boolean;
  /** Labels of the fields waiting for the user, for Previous / Next in the live view. */
  needs?: string[];
};

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export async function getLiveStatusAction(applicationId: string): Promise<LiveStatus | null> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(applicationId);
  if (!parsed.success) return null;
  // Also the follow-up for a cancel the worker never acted on; run it before reading so the result is current.
  const cancelRequested = await enforceCancelFallback(db, getRedis(), userId, parsed.data);
  const s = await getOwnedLiveSummary(db, userId, parsed.data);
  const report = s?.status === "AWAITING_HUMAN" ? await getRunReport(db, userId, parsed.data, reportKeyring()) : null;
  const demo = s ? await loadDemo(db, userId) : null;
  const submitState = s?.humanActionReason === "FINAL_REVIEW" ? await getSubmitState(db, userId, parsed.data) : null;
  const why = submitState?.noButton;
  const proven = submitState?.proof?.proven === true;
  const canSubmit = submitState ? submitOffer(submitState, report).offer : false;
  return s && demo ? { needs: report?.readable ? reviewSections(report.view).needsYou.map((e) => demo.mask(e.label)) : [], canSubmit, proven, submitLocked: s.status === "AWAITING_HUMAN" && (await isSubmitLocked(db, userId)), submitBlocked: why ? noButtonMessage(why) : null, requiredLeft: report?.readable ? requiredLeft(report.view) : null, status: s.status, failureCode: s.failureCode, humanActionReason: s.humanActionReason, humanActionDetail: demo.mask(s.humanActionDetail), cancelRequested } : null;
}

export type ViewerTokenResult = { ok: true; url: string; token: string; scope: "VIEW" | "CONTROL" } | { ok: false; error: string };

/** The raw token is returned to the page once and carried in the WebSocket subprotocol, never in a URL. */
export async function issueViewerTokenAction(applicationId: string, scope: "VIEW" | "CONTROL"): Promise<ViewerTokenResult> {
  const { userId } = await verifySession();
  const parsedId = id.safeParse(applicationId);
  const parsedScope = z.enum(["VIEW", "CONTROL"]).safeParse(scope);
  if (!parsedId.success || !parsedScope.success) return { ok: false, error: "Invalid request." };
  // The gateway enforces it for every session, whenever the lock is turned on; this only says why.
  if (parsedScope.data === "CONTROL" && (await isSubmitLocked(db, userId))) return { ok: false, error: CONTROL_LOCKED };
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
  const unavailable = { ok: false, error: "That action isn't available in the current state." };
  if (kind === "CANCEL") return (await requestRunCancel(db, getRedis(), userId, app.id)) ? { ok: true } : unavailable;
  if (app.status !== "AWAITING_HUMAN") return unavailable;
  await sendRunSignal(getRedis(), app.id, { kind, attempt: app.attemptCount, actor: "USER", userId, at: new Date().toISOString() });
  return { ok: true };
}
