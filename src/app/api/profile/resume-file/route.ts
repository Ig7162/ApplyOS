import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { listBaseResumes } from "@/db/base-resumes";
import { getDemoSettings } from "@/db/demo-mode";
import { candidateProfiles } from "@/db/schema";
import { getSession } from "@/lib/session";
import { isValidResumeKey, resumeKeyOwner, signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";

const say = (text: string, status: number) => new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });

/** The user's own uploaded resume. The signed link is made at the tap; nothing in demo mode. */
export async function GET(req: Request): Promise<Response> {
  const session = await getSession();
  if (!session) return say("Sign in first.", 401);
  const { userId } = session;
  if ((await getDemoSettings(db, userId)).on) return say("Not found", 404);
  // ?id= is one of the other resumes; without it, the main one.
  const id = new URL(req.url).searchParams.get("id");
  const key = id
    ? (await listBaseResumes(db, userId)).find((r) => r.id === id)?.fileKey
    : (await db
        .select({ key: candidateProfiles.baseResumeKey })
        .from(candidateProfiles)
        .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
        .limit(1))[0]?.key;
  if (!key || !isValidResumeKey(key) || resumeKeyOwner(key) !== userId) return say("Not found", 404);
  return new Response(null, { status: 307, headers: { Location: `/api/files/${signStorageKey(storageSigningSecret(), key, 300)}`, "Cache-Control": "private, no-store" } });
}
