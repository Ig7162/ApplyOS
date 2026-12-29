import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { getRunReport } from "@/db/run-reports";
import { attachedResume } from "@/domain/answer-source";
import { allEntries } from "@/domain/fill-report";
import { reportKeyring } from "@/lib/report-keyring";
import { getSession } from "@/lib/session";
import { isValidResumeKey, resumeKeyOwner, signStorageKey } from "@/lib/storage";
import { getStorage, storageSigningSecret } from "@/lib/storage-server";

const say = (text: string, status: number) => new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });

/**
 * The very resume file on this application's form. The signed link is made at the tap, so a review page left open does
 * not hold a dead one, and the storage key never reaches the browser. Owner-scoped; nothing in demo mode.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await getSession();
  if (!session) return say("Sign in first.", 401);
  const { userId } = session;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success || (await getDemoSettings(db, userId)).on) return say("Not found", 404);
  const report = await getRunReport(db, userId, id.data, reportKeyring());
  const key = report?.readable ? attachedResume(allEntries(report.view))?.file?.key : undefined;
  if (!key || !isValidResumeKey(key) || resumeKeyOwner(key) !== userId) return say("Not found", 404);
  if (!(await getStorage().get(key))) return say("This file has been replaced or deleted since it went on the form, so ApplyOS can't show it. Look at the form itself.", 410);
  return new Response(null, { status: 307, headers: { Location: `/api/files/${signStorageKey(storageSigningSecret(), key, 300)}`, "Cache-Control": "private, no-store" } });
}
