import { asc } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { users } from "@/db/schema";

/**
 * /system restarts shared services, so not every account may use it: the emails in OPS_ADMIN_EMAILS, or when that is unset
 * only the first account ever created (the person who set the computer up).
 */
export async function isOpsAdmin(db: Db, user: { userId: string; email: string }, allowList = process.env.OPS_ADMIN_EMAILS): Promise<boolean> {
  const emails = (allowList ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (emails.length > 0) return emails.includes(user.email.toLowerCase());
  const [first] = await db.select({ id: users.id }).from(users).orderBy(asc(users.createdAt), asc(users.id)).limit(1);
  return first?.id === user.userId;
}
