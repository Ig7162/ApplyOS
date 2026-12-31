import { db } from "@/db";
import { listFormCopies } from "@/db/form-copies";
import type { FormManifest } from "@/domain/form-copy-import";
import { isOpsAdmin } from "@/lib/ops-access";
import { verifySession } from "@/lib/session";
import { createZip } from "@/lib/zip";

/** The saved blank-form copies of the signed-in admin, for scripts/dev/import-forms.ts. */
export async function GET() {
  const session = await verifySession();
  if (!(await isOpsAdmin(db, session))) return new Response("Not found", { status: 404 });

  const rows = await listFormCopies(db, session.userId);
  const files = rows.map((r, i) => ({ path: `copies/${i + 1}.html`, content: r.html }));
  const manifest: FormManifest = {
    version: 1,
    copies: rows.map((r, i) => ({ file: `copies/${i + 1}.html`, ats: r.ats, host: r.host, capturedAt: r.capturedAt.toISOString(), signature: r.signature, fields: r.fields, ...(r.failures.length > 0 ? { failures: r.failures } : {}) })),
  };
  return new Response(Buffer.from(createZip([{ path: "manifest.json", content: JSON.stringify(manifest, null, 2) }, ...files])), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="saved-form-copies.zip"',
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
