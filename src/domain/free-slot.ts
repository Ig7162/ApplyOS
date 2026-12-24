/**
 * "Free the slot": a run waiting for an absent user is parked early when it is in the way of another one. Pure.
 */
import { z } from "zod";

export const DEFAULT_FREE_SLOT_MINUTES = 2;
export const MAX_FREE_SLOT_MINUTES = 30;
/** 0 = off. */
export const freeSlotAfterSchema = z.coerce.number().int().min(0).max(MAX_FREE_SLOT_MINUTES);

export interface IdleInput {
  /** Minutes; null or 0 = off. */
  afterMinutes: number | null;
  /** All epoch ms. */
  now: number;
  waitStartedAt: number;
  /** Last change seen on the form. */
  formActiveAt: number;
  /** Last mouse or keyboard input the gateway forwarded from a CONTROL session. Null = none seen. */
  controlInputAt: number | null;
  /** Tests shorten it. */
  minuteMs?: number;
}

/** Nothing has happened for long enough. Off means never. */
export function idleLongEnough(i: IdleInput): boolean {
  if (!i.afterMinutes) return false;
  const last = Math.max(i.waitStartedAt, i.formActiveAt, i.controlInputAt ?? 0);
  return i.now - last >= i.afterMinutes * (i.minuteMs ?? 60_000);
}

export function shouldFreeSlot(
  i: IdleInput & {
    /** No new run can be claimed while this one holds its runner. */
    slotBlocked: boolean;
    /** Another application is queued and could be claimed now. */
    otherClaimable: boolean;
    /** Submit may have been pressed: such a run is never parked. */
    submitPressed: boolean;
  },
): boolean {
  return !i.submitPressed && i.slotBlocked && i.otherClaimable && idleLongEnough(i);
}
