/** The one way into the deck, from /review and batch review. `userId` must come from verifySession(). */
import Link from "next/link";
import { db } from "@/db";
import { countFinishing, loadDeck } from "@/db/question-deck";
import { deckBannerText, type Deck } from "@/domain/question-deck";
import { reportKeyring } from "@/lib/report-keyring";

export async function DeckBanner({ userId }: { userId: string }) {
  const [{ deck }, finishing] = await Promise.all([loadDeck(db, userId, reportKeyring()), countFinishing(db, userId)]);
  return <DeckNotes deck={deck} finishing={finishing} />;
}

/** `withoutQuestions`: the caller already has its own way to the questions. */
export function DeckNotes({ deck, finishing, withoutQuestions = false }: { deck: Deck; finishing: number; withoutQuestions?: boolean }) {
  const onSite = new Set([...deck.walls.flatMap((w) => w.jobs), ...deck.cards.flatMap((c) => c.members)].map((j) => j.applicationId)).size;
  const text = deck.questions > 0 ? (withoutQuestions ? null : deckBannerText(deck)) : deck.cards.length > 0 ? (onSite === 1 ? "1 job needs you on the form" : `${onSite} jobs need you on the form`) : null;
  if (!text && finishing === 0) return null;
  const going = finishing === 0 ? null : (
    <p role="status" className="text-sm text-muted">{finishing === 1 ? "1 job is finishing by itself" : `${finishing} jobs are finishing by themselves`}</p>
  );
  return (
    <div className="flex flex-col gap-2">
      {text ? (
        <Link href="/review/questions" className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line-strong bg-card px-4 py-3 text-sm font-medium">
          <span>{text}</span>
          <span aria-hidden>→</span>
        </Link>
      ) : null}
      {going}
    </div>
  );
}
