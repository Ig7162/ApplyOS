import { getStorage, storageSigningSecret } from "@/lib/storage-server";
import { resumeKeyOwner, verifyStorageToken } from "@/lib/storage";
import { getSession } from "@/lib/session";

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/** Signed, short-lived download. The signature is not enough: the caller must also own the file. */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401 });

  const { token } = await ctx.params;
  const key = verifyStorageToken(storageSigningSecret(), token);
  if (!key || resumeKeyOwner(key) !== session.userId) return new Response("Not found", { status: 404 });

  const data = await getStorage().get(key);
  if (!data) return new Response("Not found", { status: 404 });

  const ext = key.slice(key.lastIndexOf(".") + 1);
  return new Response(Buffer.from(data), {
    headers: {
      "Content-Type": TYPES[ext] ?? "application/octet-stream",
      "Content-Disposition": `attachment; filename="resume.${ext}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
