import { and, eq, inArray, sql } from "drizzle-orm";
import { applications } from "./schema";
import type { Db } from "./application-transitions";
import { LIVE_STATUSES } from "@/domain/application-status";
import { generateLiveViewToken, hashLiveViewToken, liveViewTokenExpiry } from "@/domain/live-view-token";

export type LiveViewScope = "VIEW" | "CONTROL";

/**
 * Issue a live-view token (one slot per application; replaces any unredeemed token).
 * CONTROL tokens may only be issued while AWAITING_HUMAN. Returns the raw token ONCE; only its hash is stored.
 */
export async function issueLiveViewToken(
  db: Db,
  applicationId: string,
  scope: LiveViewScope,
  now = new Date(),
  /** When given, the application must belong to this user (use from any user-facing code path). */
  ownerUserId?: string,
) {
  const raw = generateLiveViewToken();
  const statuses = scope === "CONTROL" ? (["AWAITING_HUMAN"] as const) : LIVE_STATUSES;
  const rows = await db
    .update(applications)
    .set({ vncTokenHash: hashLiveViewToken(raw), vncTokenScope: scope, vncTokenExpiresAt: liveViewTokenExpiry(now) })
    .where(
      and(
        eq(applications.id, applicationId),
        inArray(applications.status, [...statuses]),
        ownerUserId ? eq(applications.userId, ownerUserId) : undefined,
      ),
    )
    .returning({ id: applications.id });
  if (rows.length === 0) throw new Error(`Cannot issue ${scope} token for application ${applicationId} in its current state`);
  return { token: raw, expiresAt: liveViewTokenExpiry(now) };
}

export interface RedeemedToken {
  userId: string;
  status: "RUNNING" | "AWAITING_HUMAN";
  attemptCount: number;
  runnerHost: string | null;
  vncWsPort: number | null;
  scope: LiveViewScope;
}

/**
 * Atomically consume a token (single use: the UPDATE clears the columns). The old scope is captured with a
 * locked subselect because RETURNING only sees post-update values.
 */
export async function redeemLiveViewToken(
  db: Db,
  applicationId: string,
  rawToken: string,
  /** When given, only this user's application can be redeemed, so another user cannot burn the token. */
  ownerUserId?: string,
): Promise<RedeemedToken | null> {
  const hash = hashLiveViewToken(rawToken);
  const result = await db.execute(sql`
    UPDATE applications a
       SET vnc_token_hash = NULL, vnc_token_scope = NULL, vnc_token_expires_at = NULL
      FROM (
        SELECT id, vnc_token_scope
          FROM applications
         WHERE id = ${applicationId}
           AND vnc_token_hash = ${hash}
           AND vnc_token_expires_at > now()
           AND status IN ('RUNNING','AWAITING_HUMAN')
           ${ownerUserId ? sql`AND user_id = ${ownerUserId}` : sql``}
           FOR UPDATE
      ) old
     WHERE a.id = old.id
    RETURNING a.user_id AS "userId", a.status AS "status", a.attempt_count AS "attemptCount",
              a.runner_host AS "runnerHost", a.vnc_ws_port AS "vncWsPort", old.vnc_token_scope AS "scope"
  `);
  const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as RedeemedToken[];
  return rows[0] ?? null;
}
