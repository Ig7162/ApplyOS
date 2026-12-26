import { z } from "zod";
import { db } from "@/db";
import { getPlan, getSkillSource } from "@/db/skill-plans";
import { starterFiles } from "@/domain/skill-templates";
import { verifySession } from "@/lib/session";
import { createZip } from "@/lib/zip";

/** The owner's starter zip, built from the saved plan. Nothing is stored. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const plan = id.success ? await getPlan(db, userId, id.data) : null;
  if (!plan || plan.status === "DROPPED") return new Response("Not found", { status: 404 });
  const source = await getSkillSource(db, userId);
  const mention = new URL(req.url).searchParams.get("mention") === "1";
  const zip = createZip(starterFiles({ skill: plan.skill, idea: plan.plan.idea, fullName: source?.basics.fullName ?? "", year: plan.createdAt.getUTCFullYear(), company: mention ? plan.plan.company?.name : undefined }));
  const name = `${plan.skill.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project"}-starter.zip`;
  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
