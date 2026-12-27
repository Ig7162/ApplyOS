import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { QuestionDeck } from "@/components/review/question-deck";
import { db } from "@/db";
import { loadDeckView } from "@/lib/deck-view";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

async function Deck() {
  const { userId } = await verifySession();
  return <QuestionDeck view={await loadDeckView(db, userId, reportKeyring())} />;
}

export default function QuestionsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Deck />
    </Suspense>
  );
}
