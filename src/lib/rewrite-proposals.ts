/**
 * The pending one-bullet rewrite of a tailored resume, kept in Redis until the owner accepts or dismisses it. Nothing in
 * the draft changes before that. Callers must have checked that `rowId` belongs to the user. Holds resume text: never log it.
 */
import { z } from "zod";

export const REWRITE_TTL_SECONDS = 900;
/** A request still pending after this is not coming back. */
export const REWRITE_STALE_MS = 60_000;

export const proposalSchema = z.object({
  status: z.enum(["PENDING", "READY", "FAILED"]),
  at: z.number(),
  text: z.string().max(600).optional(),
  reason: z.string().max(400).optional(),
});
export type Proposal = z.infer<typeof proposalSchema>;

export interface ProposalStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

const keyFor = (rowId: string, at: string) => `applyos:tailor:rewrite:${rowId}:${at}`;

export async function saveProposal(redis: ProposalStore, rowId: string, at: string, proposal: Proposal): Promise<void> {
  await redis.set(keyFor(rowId, at), JSON.stringify(proposalSchema.parse(proposal)), "EX", REWRITE_TTL_SECONDS);
}

export async function readProposal(redis: ProposalStore, rowId: string, at: string, nowMs: number = Date.now()): Promise<Proposal | null> {
  const raw = await redis.get(keyFor(rowId, at));
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = proposalSchema.safeParse(json);
  if (!parsed.success) return null;
  if (parsed.data.status === "PENDING" && nowMs - parsed.data.at > REWRITE_STALE_MS) return { status: "FAILED", at: parsed.data.at, reason: "The rewrite did not come back. Try again." };
  return parsed.data;
}

export async function clearProposal(redis: ProposalStore, rowId: string, at: string): Promise<void> {
  await redis.del(keyFor(rowId, at));
}
