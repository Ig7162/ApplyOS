/** "One answer clears 3 applications": sent when a new handoff joins such a group, at most once an hour per user. */
import type { Db } from "@/db/application-transitions";
import { loadHandoffGroups } from "@/db/handoff-groups";
import { handoffGroupMessage } from "@/domain/push-messages";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import type { SendPush } from "@/lib/push";
import type { OnceStore } from "./handoff-killer-push";

export const PUSH_GROUP_MIN = 3;
const sentKey = (userId: string) => `applyos:handoff-group:sent:${userId}`;

export async function pushHandoffGroup(deps: {
  db: Db;
  redis: OnceStore;
  push: SendPush;
  keyring: EeoKeyring | null;
  userId: string;
  applicationId: string;
}): Promise<void> {
  const { db, redis, push, keyring, userId, applicationId } = deps;
  if ((await redis.get(sentKey(userId))) !== null) return;
  // Largest first, so the first one holding this application is the one to announce.
  const group = (await loadHandoffGroups(db, userId, keyring)).find((g) => g.members.some((m) => m.applicationId === applicationId));
  if (!group || group.members.length < PUSH_GROUP_MIN) return;
  if ((await redis.set(sentKey(userId), "1", "EX", 3600, "NX")) !== "OK") return;
  const result = await push(userId, handoffGroupMessage(group.members.length));
  if (result.sent === 0) await redis.del(sentKey(userId));
}
