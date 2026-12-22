"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { isOpsAdmin } from "@/lib/ops-access";
import { OPS_REQUESTS_KEY, opsFixActionSchema, UPDATE_TOGGLE_KEY, type OpsRequest } from "@/lib/ops-protocol";
import { getRedis } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";

async function requireAdmin() {
  const session = await verifySession();
  if (!(await isOpsAdmin(db, session))) notFound();
}

async function send(request: OpsRequest) {
  const redis = getRedis();
  await redis.lpush(OPS_REQUESTS_KEY, JSON.stringify(request));
  await redis.expire(OPS_REQUESTS_KEY, 120);
  revalidatePath("/system");
}

export async function runChecksAction() {
  await requireAdmin();
  await send({ type: "run_checks", at: Date.now() });
}

/** Only an action from the fixed list is ever forwarded; anything else is ignored. */
export async function fixAction(formData: FormData) {
  await requireAdmin();
  const action = opsFixActionSchema.safeParse(formData.get("action"));
  if (action.success) await send({ type: "fix", action: action.data, at: Date.now() });
}

export async function setAutoUpdateAction(formData: FormData) {
  await requireAdmin();
  const value = z.enum(["on", "off"]).safeParse(formData.get("value"));
  if (!value.success) return;
  await getRedis().set(UPDATE_TOGGLE_KEY, value.data);
  // So the updater looks at once instead of at its next interval.
  await send({ type: "run_checks", at: Date.now() });
}
