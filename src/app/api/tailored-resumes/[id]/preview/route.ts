import { z } from "zod";
import { db } from "@/db";
import { getTailoredById, getTailorSubject } from "@/db/tailored-resumes";
import { renderResumePdf } from "@/lib/resume-pdf";
import { verifySession } from "@/lib/session";
import { resumeKeyOwner } from "@/lib/storage";
import { getStorage } from "@/lib/storage-server";

const notFound = () => new Response("Not found", { status: 404 });

/**
 * The tailored resume as a PDF, shown inline so it can be checked before it is approved or used.
 * A draft is rendered from what is saved now and never stored. An approved version returns the stored file,
 * because those exact bytes are what a run uploads. Content holds personal data: never log it.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return new Response("Invalid request", { status: 400 });

  const row = await getTailoredById(db, userId, id.data);
  if (!row) return notFound();

  let bytes: Uint8Array;
  if (row.status === "APPROVED") {
    const stored = resumeKeyOwner(row.fileKey) === userId ? await getStorage().get(row.fileKey) : null;
    if (!stored) return notFound();
    bytes = stored;
  } else {
    const subject = await getTailorSubject(db, userId, row.applicationId);
    if (!subject) return notFound();
    bytes = (await renderResumePdf(row.content, subject.source.basics)).bytes;
  }

  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="resume-preview.pdf"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
