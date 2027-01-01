import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { QuestionDeck } from "@/components/review/question-deck";
import { db } from "@/db";
import { cardIds, loadDeckView, onlyCards } from "@/lib/deck-view";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

async function Deck({ searchParams }: { searchParams: PageProps<"/review/questions">["searchParams"] }) {
  const { userId } = await verifySession();
  const only = cardIds((await searchParams).only);
  const view = await loadDeckView(db, userId, reportKeyring());
  return only ? <QuestionDeck key={only.join()} view={onlyCards(view, only)} back={{ href: "/review/sprint", label: "10 minutes" }} /> : <QuestionDeck view={view} />;
}

export default function QuestionsPage({ searchParams }: PageProps<"/review/questions">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Deck searchParams={searchParams} />
    </Suspense>
  );
}
