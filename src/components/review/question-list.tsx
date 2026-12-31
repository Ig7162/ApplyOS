"use client";

/** Every question of the deck at a glance: what one answer settles for many forms, apart from what belongs to one job. */
import type { DeckCardView } from "@/lib/deck-view";

const GROUPS: ReadonlyArray<{ id: string; title: string; about: string; holds: (c: DeckCardView) => boolean }> = [
  { id: "once", title: "Answer once", about: "One answer fills every form that asks.", holds: (c) => c.type !== "form" && c.scope !== "job" },
  { id: "job", title: "For one job", about: "These are never reused.", holds: (c) => c.type !== "form" && c.scope === "job" },
  { id: "form", title: "On the form itself", about: "These can't be answered here.", holds: (c) => c.type === "form" },
];

export function QuestionList({ cards, saved, current, onOpen }: {
  cards: readonly DeckCardView[];
  saved: (id: string) => boolean;
  current: number;
  onOpen: (index: number) => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      {GROUPS.map((g) => {
        const rows = cards.flatMap((card, index) => (g.holds(card) ? [{ card, index }] : []));
        if (rows.length === 0) return null;
        return (
          <section key={g.id} aria-labelledby={`list-${g.id}`} className="flex flex-col gap-2">
            <div>
              <h2 id={`list-${g.id}`} className="text-base font-semibold">{g.title}</h2>
              <p className="text-sm text-muted">{g.about}</p>
            </div>
            <ul className="divide-y divide-line rounded-xl border border-line bg-card">
              {rows.map(({ card, index }) => (
                <li key={card.id}>
                  <button type="button" onClick={() => onOpen(index)} aria-current={index === current ? "step" : undefined} className="flex !min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left">
                    <span className="min-w-0">
                      <span className="line-clamp-2 break-words text-base">{card.title}</span>
                      <span className="block truncate text-sm text-muted">{card.companies}{card.role ? ` · ${card.role}` : ""}</span>
                    </span>
                    {saved(card.id) ? <span className="shrink-0 text-sm font-medium text-success-ink">✓ Saved</span> : <span aria-hidden className="shrink-0 text-muted">›</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
