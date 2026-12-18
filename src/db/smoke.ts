/* Constraint smoke test. Run against a LOCAL, freshly migrated database only: pnpm db:smoke */
import { and, eq } from "drizzle-orm";
import { db, schema } from "./index";
import type { NewApplication, NewOutreachDraft } from "./schema";
import { resumeDataSchema } from "./types";

const { users, candidateProfiles, applications, outreachDrafts } = schema;

function pgCode(e: unknown): string | undefined {
  const err = e as { code?: string; cause?: { code?: string } };
  return err.code ?? err.cause?.code;
}

async function expectCode(label: string, code: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    if (pgCode(e) === code) return console.log(`ok   ${label} (${code})`);
    throw new Error(`${label}: expected ${code}, got ${pgCode(e)}: ${(e as Error).message}`);
  }
  throw new Error(`${label}: expected ${code}, but the statement succeeded`);
}

async function main() {
  const email = `smoke-${Date.now()}@example.com`;
  const [user] = await db.insert(users).values({ email, name: "Smoke" }).returning();

  const resume = resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Smoke Test", email, location: { country: "US" } },
  });
  const [profile] = await db
    .insert(candidateProfiles)
    .values({ userId: user.id, resumeData: resume, isDefault: true })
    .returning();
  console.log("ok   eeo default:", JSON.stringify(profile.eeoDefaults));

  const base = {
    userId: user.id,
    candidateProfileId: profile.id,
    jobUrl: "https://boards.greenhouse.io/acme/jobs/1",
    jobUrlNormalized: "boards.greenhouse.io/acme/jobs/1",
    company: "Acme",
    role: "Engineer",
  } satisfies NewApplication;

  const [app] = await db.insert(applications).values(base).returning();
  console.log("ok   default status:", app.status);

  await expectCode("duplicate application", "23505", () => db.insert(applications).values(base));
  await expectCode("second default profile", "23505", () =>
    db.insert(candidateProfiles).values({ userId: user.id, resumeData: resume, isDefault: true }),
  );
  await expectCode("FAILED without reason", "23514", () =>
    db.update(applications).set({ status: "FAILED" }).where(eq(applications.id, app.id)),
  );
  await expectCode("AWAITING_HUMAN without reason", "23514", () =>
    db.update(applications).set({ status: "AWAITING_HUMAN" }).where(eq(applications.id, app.id)),
  );
  await expectCode("VNC port while QUEUED", "23514", () =>
    db.update(applications).set({ vncWsPort: 6080 }).where(eq(applications.id, app.id)),
  );

  // Compare-and-swap: SUBMITTED -> RUNNING must match zero rows when the expected status is wrong.
  const swapped = await db
    .update(applications)
    .set({ status: "RUNNING" })
    .where(and(eq(applications.id, app.id), eq(applications.status, "SUBMITTED")))
    .returning();
  if (swapped.length !== 0) throw new Error("CAS update should have matched zero rows");
  console.log("ok   compare-and-swap miss returns 0 rows");

  const draft = {
    userId: user.id,
    applicationId: app.id,
    recruiterName: "Pat Recruiter",
    recruiterEmail: "pat@example.com",
    channel: "EMAIL",
    generatedMessage: "Hi Pat...",
  } satisfies NewOutreachDraft;
  const [d] = await db.insert(outreachDrafts).values(draft).returning();
  await expectCode("APPROVED without approved_at", "23514", () =>
    db.update(outreachDrafts).set({ status: "APPROVED" }).where(eq(outreachDrafts.id, d.id)),
  );
  await expectCode("EMAIL channel without email", "23514", () =>
    db.insert(outreachDrafts).values({ ...draft, recruiterEmail: null, recruiterLinkedinUrl: "https://linkedin.com/in/x" }),
  );
  await expectCode("no contact at all", "23514", () =>
    db.insert(outreachDrafts).values({ ...draft, recruiterEmail: null }),
  );
  await db
    .update(outreachDrafts)
    .set({ status: "APPROVED", approvedAt: new Date() })
    .where(eq(outreachDrafts.id, d.id));
  console.log("ok   APPROVED with approved_at");

  await db.delete(applications).where(eq(applications.id, app.id));
  await db.delete(users).where(eq(users.id, user.id)); // cascades profile + drafts
  console.log("smoke test passed");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
