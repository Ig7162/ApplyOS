/** Pure sliding-window pacing: how long to wait before a request so a per-minute limit is not exceeded. */

export interface PaceEntry {
  atMs: number;
  tokens: number;
}

export interface PaceLimits {
  requestsPerMinute: number;
  /** Undefined = no token budget. */
  tokensPerMinute?: number;
}

export const PACE_WINDOW_MS = 60_000;

export const estimateTokens = (chars: number, maxTokens: number): number => Math.ceil(chars / 4) + maxTokens;

/** 0 = send now. A request bigger than the whole budget waits for an empty window, then goes. */
export function paceDelayMs(history: readonly PaceEntry[], nowMs: number, tokens: number, limits: PaceLimits): number {
  const live = history.filter((e) => nowMs - e.atMs < PACE_WINDOW_MS).sort((a, b) => a.atMs - b.atMs);
  const budget = limits.tokensPerMinute;
  const need = budget === undefined ? 0 : Math.min(tokens, budget);
  let used = live.reduce((sum, e) => sum + e.tokens, 0);
  let count = live.length;
  let wait = 0;
  for (const e of live) {
    if (count < limits.requestsPerMinute && (budget === undefined || used + need <= budget)) break;
    wait = e.atMs + PACE_WINDOW_MS - nowMs;
    used -= e.tokens;
    count -= 1;
  }
  return wait;
}
