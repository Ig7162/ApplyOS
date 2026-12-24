/** The human wait's "Free the slot" check (domain/free-slot.ts). Parking itself is the run processor's. */
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { hasClaimableQueued } from "@/db/free-slot";
import { getAutoSubmitAttempt } from "@/db/submissions";
import { idleLongEnough, shouldFreeSlot } from "@/domain/free-slot";
import { controlInputKey } from "@/lib/redis";
import { hasFreeSlot, type CapacityDeps } from "./run-capacity";

export interface ReleaserInput {
  deps: CapacityDeps & { db: Db; redis: Redis; now?: () => Date; freeSlotMinuteMs?: number };
  applicationId: string;
  /** Null = off. */
  afterMinutes: number | null;
  formActiveAt(): number;
  submitPressed(): boolean;
  /** A fresh read of the form, so typing since the last poll counts. */
  look(): Promise<void>;
  /** Saves the filled form. False = it cannot be parked; the wait carries on. */
  park(): Promise<boolean>;
  log: Logger;
}

/** Called on every poll of one human wait. True once the form is parked and the runner may go. */
export function slotReleaser(i: ReleaserInput): () => Promise<boolean> {
  const { deps: d } = i;
  const waitStartedAt = Date.now();
  const idle = async () => {
    const seen = Number(await d.redis.get(controlInputKey(i.applicationId)));
    return {
      afterMinutes: i.afterMinutes, now: Date.now(), waitStartedAt, formActiveAt: i.formActiveAt(),
      controlInputAt: Number.isFinite(seen) && seen > 0 ? seen : null,
      ...(d.freeSlotMinuteMs !== undefined ? { minuteMs: d.freeSlotMinuteMs } : {}),
    };
  };
  let gaveUp = false;
  return async () => {
    if (!i.afterMinutes || gaveUp) return false;
    try {
      // The cheap test first: the database and Docker are only asked once the form has been left alone.
      if (!idleLongEnough(await idle())) return false;
      const otherClaimable = await hasClaimableQueued(d.db, i.applicationId, d.now?.() ?? new Date());
      if (!otherClaimable || (await hasFreeSlot(d))) return false;
      await i.look();
      const submitPressed = i.submitPressed() || (await getAutoSubmitAttempt(d.db, i.applicationId)) !== null;
      if (!shouldFreeSlot({ ...(await idle()), slotBlocked: true, otherClaimable, submitPressed })) return false;
      gaveUp = !(await i.park());
      return !gaveUp;
    } catch (e) {
      i.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not check whether to free the slot");
      return false;
    }
  };
}
