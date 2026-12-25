/** Pure button logic for the live viewer. */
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

/** The line saying why the run waits. For form work it follows what is left, as last re-read from the page. */
export function handoffLine(input: { reason: string | null; detail: string | null; fallback: string; requiredLeft: number | null }): string {
  const base = input.detail ?? input.fallback;
  const formWork = input.reason === "UNKNOWN_FIELD" || input.reason === "FINAL_REVIEW";
  if (!formWork || input.requiredLeft === null) return base;
  if (input.requiredLeft === 0) return "All required fields are filled — review and press Submit yourself.";
  const count = `${input.requiredLeft} required ${input.requiredLeft === 1 ? "field still needs" : "fields still need"} you.`;
  return input.detail ? `${count} ${input.detail}` : count;
}

/** The one main thing to do while a run waits for the user. */
export type LeadAction = "submit" | "resume" | "control" | "none";

export function leadAction(input: {
  reason: string | null;
  /** The user holds the browser right now. */
  controlling: boolean;
  requiredLeft: number | null;
  /** The task card has answer boxes. */
  inline: boolean;
  /** At the final review: ApplyOS has no Submit button to press. */
  submitBlocked?: boolean;
}): { action: LeadAction; primary: boolean } {
  if (input.controlling) return { action: "resume", primary: true };
  // The Workday card brings its own two buttons.
  if (input.reason === "WORKDAY_ACCOUNT") return { action: "none", primary: false };
  if (input.reason === "FINAL_REVIEW") return { action: input.submitBlocked ? "control" : "submit", primary: true };
  if (input.reason === "UNKNOWN_FIELD") {
    if (input.requiredLeft === 0) return { action: "resume", primary: true };
    // Answering here is the main action; the browser is the fallback.
    if (input.inline) return { action: "control", primary: false };
  }
  return { action: "control", primary: true };
}
