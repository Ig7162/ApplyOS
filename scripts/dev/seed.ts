/** Creates a user, profile and QUEUED application pointing at the fixture site. Prints the application id. */
import { db } from "@/db";
import { applications, candidateProfiles, users } from "@/db/schema";
import { resumeDataSchema } from "@/db/types";

async function main() {
  const email = `dev-${Date.now()}@example.com`;
  const [user] = await db.insert(users).values({ email, name: "Dev User" }).returning();
  const resumeData = resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Dev User", email, location: { country: "US" } },
  });
  const [profile] = await db.insert(candidateProfiles).values({ userId: user.id, isDefault: true, resumeData }).returning();
  const jobUrl = process.argv[2] ?? "http://fixtures/job/basic";
  const [app] = await db
    .insert(applications)
    .values({
      userId: user.id, candidateProfileId: profile.id, jobUrl, jobUrlNormalized: `${jobUrl}#${Date.now()}`,
      company: "Fixture Co", role: "Test Engineer",
    })
    .returning({ id: applications.id });
  console.log(app.id);
  process.exit(0);
}
main();
