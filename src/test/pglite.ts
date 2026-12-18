import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/db/schema";

/** Fresh in-memory Postgres with all migrations applied. */
export async function createTestDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  return { db, client, close: () => client.close() };
}

export type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

let seq = 0;
/** Insert a user, default profile and QUEUED application; returns ids. */
export async function seedApplication(db: TestDb, overrides: Partial<typeof schema.applications.$inferInsert> = {}) {
  seq += 1;
  const [user] = await db.insert(schema.users).values({ email: `u${seq}-${Date.now()}@example.com` }).returning();
  const [profile] = await db
    .insert(schema.candidateProfiles)
    .values({
      userId: user.id,
      isDefault: true,
      resumeData: { schemaVersion: 1, basics: { fullName: "T", email: user.email, location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
    })
    .returning();
  const [app] = await db
    .insert(schema.applications)
    .values({
      userId: user.id,
      candidateProfileId: profile.id,
      jobUrl: `http://fixtures/job/${seq}`,
      jobUrlNormalized: `fixtures/job/${seq}`,
      company: "Acme",
      role: "Engineer",
      ...overrides,
    })
    .returning();
  return { user, profile, app };
}
