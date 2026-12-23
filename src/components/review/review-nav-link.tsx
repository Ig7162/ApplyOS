import Link from "next/link";
import { Suspense } from "react";
import { db } from "@/db";
import { countAwaitingReview } from "@/db/review-queue";
import { countPrepared } from "@/db/prepared";
import { verifySession } from "@/lib/session";

async function Count() {
  const { userId } = await verifySession();
  const n = (await countAwaitingReview(db, userId)) + (await countPrepared(db, userId));
  return n > 0 ? <span className="ml-1 rounded-full bg-red-600 px-1.5 text-xs font-medium text-white">({n})</span> : <span> (0)</span>;
}

/** "Review (N)" for page headers. Server component. */
export function ReviewNavLink() {
  return (
    <Link href="/review" className="tap text-sm underline">
      Review
      <Suspense fallback={null}>
        <Count />
      </Suspense>
    </Link>
  );
}
