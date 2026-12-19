/**
 * pnpm dev:seed [jobUrl] [--email you@example.com]
 * Creates a QUEUED application pointing at the fixture site and prints its id.
 * With --email, the application is attached to that existing account (so you can open its live page
 * while signed in as yourself); the account needs a saved default profile. Without it, a throwaway user is created.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications, candidateProfiles, users } from "@/db/schema";
import { resumeDataSchema } from "@/db/types";

async function main() {
  const args = process.argv.slice(2);
  const ei = args.indexOf("--email");
  const existingEmail = ei === -1 ? null : args[ei + 1];
  if (ei !== -1 && !existingEmail) throw new Error("usage: pnpm dev:seed [jobUrl] [--email you@example.com]");
  const positional = args.filter((a, i) => !a.startsWith("--") && i !== ei + 1);

  let userId: string;
  let profileId: string;
  if (existingEmail) {
    const [user] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${existingEmail.toLowerCase()}`).limit(1);
    if (!user) throw new Error(`No account with email ${existingEmail}. Sign up in the app first.`);
    const [profile] = await db
      .select({ id: candidateProfiles.id })
      .from(candidateProfiles)
      .where(and(eq(candidateProfiles.userId, user.id), eq(candidateProfiles.isDefault, true)))
      .limit(1);
    if (!profile) throw new Error("That account has no saved profile. Save one under Profile & resume first.");
    userId = user.id;
    profileId = profile.id;
  } else {
    const email = `dev-${Date.now()}@example.com`;
    const [user] = await db.insert(users).values({ email, name: "Dev User" }).returning();
    const resumeData = resumeDataSchema.parse({
      schemaVersion: 1,
      basics: { fullName: "Dev User", email, location: { country: "US" } },
    });
    const [profile] = await db.insert(candidateProfiles).values({ userId: user.id, isDefault: true, resumeData }).returning();
    userId = user.id;
    profileId = profile.id;
  }
  const jobUrl = positional[0] ?? "http://fixtures/job/basic";
  const [app] = await db
    .insert(applications)
    .values({
      userId, candidateProfileId: profileId, jobUrl, jobUrlNormalized: `${jobUrl}#${Date.now()}`,
      company: "Fixture Co", role: "Test Engineer",
    })
    .returning({ id: applications.id });
  console.log(app.id);
  process.exit(0);
}
main();
