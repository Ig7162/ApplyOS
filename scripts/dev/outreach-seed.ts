/** Creates one EMAIL and one LINKEDIN outreach draft for an existing user: pnpm dev:outreach-seed you@example.com */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { createOutreachDraft } from "@/db/outreach-transitions";
import { users } from "@/db/schema";

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: pnpm dev:outreach-seed <user email>");
    process.exit(1);
  }
  const [user] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email.toLowerCase())).limit(1);
  if (!user) {
    console.error("No user with that email. Sign up in the app first.");
    process.exit(1);
  }

  const emailDraft = await createOutreachDraft(db, user.id, "SYSTEM", {
    channel: "EMAIL",
    recruiterName: "Pat Recruiter",
    recruiterEmail: "pat.recruiter@example.com",
    subject: "Interested in the Software Engineer role",
    generatedMessage: "Hi Pat,\n\nI just applied for the Software Engineer role and wanted to introduce myself.\n\nThanks,\nDev",
    model: "dev-seed",
  });
  const linkedinDraft = await createOutreachDraft(db, user.id, "SYSTEM", {
    channel: "LINKEDIN",
    recruiterName: "Sam Sourcer",
    recruiterLinkedinUrl: "https://www.linkedin.com/in/sam-sourcer",
    generatedMessage: "Hi Sam, I applied for the Software Engineer role and would love to connect.",
    model: "dev-seed",
  });
  console.log(emailDraft.id, linkedinDraft.id);
  process.exit(0);
}
main();
