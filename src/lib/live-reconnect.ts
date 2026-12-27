/** Pure decisions for the live viewer's automatic (view-only) connect and retry. */

export type LiveConn = "idle" | "connecting" | "connected" | "closed";

/** Delays before automatic retry 1..6 of one live episode (the first connect is immediate). */
export const RECONNECT_DELAYS_MS: readonly number[] = [1000, 2000, 5000, 10000, 10000, 10000];

export const MAX_AUTO_RETRIES = RECONNECT_DELAYS_MS.length;

export function isLiveStatus(status: string): boolean {
  return status === "RUNNING" || status === "AWAITING_HUMAN";
}

/**
 * Delay before the next automatic retry. `attempt` is the number of automatic
 * retries already used in this episode (0 = none yet). Returns null when the budget is spent.
 */
export function reconnectDelayMs(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 0) return null;
  return RECONNECT_DELAYS_MS[attempt] ?? null;
}

export type AutoConnectInput = {
  status: string;
  conn: LiveConn;
  busy: boolean;
  userDisconnected: boolean;
  /** Automatic retries already used in this live episode. */
  attempts: number;
};

/** True when the viewer should open a VIEW connection by itself right now. Never used for CONTROL. */
export function shouldAutoConnect(input: AutoConnectInput): boolean {
  if (!isLiveStatus(input.status)) return false;
  if (input.conn !== "idle" && input.conn !== "closed") return false;
  if (input.busy || input.userDisconnected) return false;
  return reconnectDelayMs(input.attempts) !== null;
}
