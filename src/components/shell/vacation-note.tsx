import Link from "next/link";
import { db } from "@/db";
import { getVacation } from "@/db/vacation";

/** One line on the pages where work would otherwise be expected to happen. */
export async function VacationNote({ userId }: { userId: string }) {
  const vacation = await getVacation(db, userId);
  if (!vacation.on) return null;
  return (
    <p role="status" className="rounded-lg bg-warn p-3 text-sm text-warn-ink">
      Vacation is on{vacation.until ? ` until ${vacation.until}` : ""}: nothing runs and you get no notifications.{" "}
      <Link href="/profile?tab=automation#vacation" className="tap underline">Change</Link>
    </p>
  );
}
