/** Pure button logic for the live viewer. */
import { isSecurityCodeDetail } from "@/domain/security-code";
import { isGreyedButton, isNoticeGate } from "@/domain/block-page";
import { isLiveStatus, type LiveConn } from "./live-reconnect";

/** Disconnect is offered whenever there is something to stop. It never depends on a pending server call. */
export function canDisconnect(conn: LiveConn, autoPending: boolean): boolean {
  return conn === "connected" || conn === "connecting" || autoPending;
}

export function cancelButton(input: { status: string; cancelling: boolean }): { label: string; disabled: boolean } {
  const live = isLiveStatus(input.status);
  if (live && input.cancelling) return { label: "Cancelling…", disabled: true };
  return { label: "Cancel run", disabled: !live };
}

export interface DisconnectRefs {
  /** The open noVNC connection, if any. */
  rfb: { current: { disconnect(): void } | null };
  retryTimer: { current: ReturnType<typeof setTimeout> | null };
}

/**
 * Drops the connection and any scheduled retry, synchronously. The refs are cleared BEFORE disconnect() so the
 * connection's own "disconnect" event is recognised as ours and triggers no reconnect.
 */
export function dropConnection(refs: DisconnectRefs): void {
  if (refs.retryTimer.current !== null) clearTimeout(refs.retryTimer.current);
  refs.retryTimer.current = null;
  const open = refs.rfb.current;
  refs.rfb.current = null;
  open?.disconnect();
}

/** How the "not submitted yet" note starts. */
export const NOT_SUBMITTED = "Not submitted yet.";

/** The line saying why the run waits. For form work it follows what is left, as last re-read from the page. */
export function handoffLine(input: { reason: string | null; detail: string | null; fallback: string; requiredLeft: number | null }): string {
  const base = input.detail ?? input.fallback;
  // The worker's own word after a "done" tap names what is missing: it is not summed up.
  if (input.detail?.startsWith(NOT_SUBMITTED)) return input.detail;
  const formWork = input.reason === "UNKNOWN_FIELD" || input.reason === "FINAL_REVIEW";
  if (!formWork || input.requiredLeft === null || isNoticeGate(input.detail) || isGreyedButton(input.detail)) return base;
  // Only a final review has anything to press Submit on.
  if (input.requiredLeft === 0 && input.reason !== "FINAL_REVIEW") return base;
  if (input.requiredLeft === 0) return "All required fields are filled — review and press Submit yourself.";
  const count = `${input.requiredLeft} required ${input.requiredLeft === 1 ? "field still needs" : "fields still need"} you.`;
  return input.detail ? `${count} ${input.detail}` : count;
}

/** The one main thing to do while a run waits for the user. */
/** "submit" opens the ready page; "submit-now" presses from here; "press" = only the site's own button can. */
export type LeadAction = "submit" | "submit-now" | "press" | "resume" | "control" | "none";

export function leadAction(input: {
  reason: string | null;
  /** The user holds the browser right now. */
  controlling: boolean;
  requiredLeft: number | null;
  /** The task card has answer boxes. */
  inline: boolean;
  /** At the final review: ApplyOS has no Submit button to press. */
  submitBlocked?: boolean;
  /** At the final review: ApplyOS can press Submit for this form right now. */
  canSubmit?: boolean;
  /** The submit lock is on: nobody can take control and nothing is sent. */
  locked?: boolean;
  /** The handoff's own words: some can only be dealt with on the page. */
  detail?: string | null;
}): { action: LeadAction; primary: boolean } {
  if (input.locked) {
    // What was answered here can still be handed back; it never sends.
    return input.reason === "UNKNOWN_FIELD" && input.requiredLeft === 0 ? { action: "resume", primary: true } : { action: "none", primary: false };
  }
  // Greenhouse's emailed code: typed and sent on the page, by the user.
  if (isSecurityCodeDetail(input.detail)) return input.controlling ? { action: "press", primary: false } : { action: "control", primary: true };
  if (input.controlling && input.reason === "FINAL_REVIEW") return input.canSubmit ? { action: "submit-now", primary: true } : { action: "press", primary: false };
  if (input.controlling) return { action: "resume", primary: true };
  // The Workday card brings its own two buttons.
  if (input.reason === "WORKDAY_ACCOUNT") return { action: "none", primary: false };
  if (input.reason === "FINAL_REVIEW") return { action: input.submitBlocked ? "control" : "submit", primary: true };
  if (isNoticeGate(input.detail) || isGreyedButton(input.detail)) return { action: "control", primary: true };
  if (input.reason === "UNKNOWN_FIELD") {
    if (input.requiredLeft === 0) return { action: "resume", primary: true };
    // Answering here is the main action; the browser is the fallback.
    if (input.inline) return { action: "control", primary: false };
  }
  return { action: "control", primary: true };
}
