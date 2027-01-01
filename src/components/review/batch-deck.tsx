"use client";

import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { buttonClass } from "@/components/ui/button";
import { menuItemClass } from "@/components/ui/menu-item";
import { RowMenu } from "@/components/ui/row-menu";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { approveBatchAction, discardBatchAction } from "@/app/review/batch/actions";
import { openPreparedAction } from "@/app/review/actions";
import { currentIndex, keyCommand, stepIndex, swipeCommand, type BatchCommand } from "@/domain/batch-review";
import { isHidden, NO_SAVES, saveReducer, type SaveEvent } from "@/domain/deck-saves";

/** The one thing to do with a card. */
export type DeckLead =
  /** Open at its final review: read and Submit on the ready page. */
  | { kind: "submit" }
  /** Saved and complete. `savedAt` names the answers on the card. */
  | { kind: "approve"; savedAt: string }
  | { kind: "answer" }
  | { kind: "open" };

export interface DeckCard {
  id: string;
  name: string;
  company: string;
  lead: DeckLead;
  /** Server-rendered card body. */
  body: ReactNode;
}

const primary = buttonClass("primary", "w-full justify-center whitespace-nowrap sm:w-auto sm:px-8");
const secondary = buttonClass("secondary", "justify-center");
const MAX_DOTS = 12;

const HINT_KEY = "applyos:swipe-hint";
/** Whether the swipe hint was already put away on this device. On the server, and with storage off, it counts as seen. */
function useHint(): [boolean, () => void] {
  const [closed, setClosed] = useState(false);
  const seen = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return window.localStorage.getItem(HINT_KEY) !== null;
      } catch {
        return true;
      }
    },
    () => true,
  );
  const close = useCallback(() => {
    setClosed(true);
    try {
      window.localStorage.setItem(HINT_KEY, "1");
    } catch {
      // Storage off: it only stays away for this visit.
    }
  }, []);
  return [!seen && !closed, close];
}

/** An approved form comes back as a card to submit, or saved again: only the card that was dealt with is gone. */
const keyOf = ({ id, lead }: DeckCard) => `${id}:${lead.kind}:${lead.kind === "approve" ? lead.savedAt : ""}`;

// Outside the component: changing the order remounts the deck while saves are still on their way.
let saves = NO_SAVES;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** Applied at once, so a second press before the next render sees it. False when nothing changed. */
function record(event: SaveEvent): boolean {
  const next = saveReducer(saves, event);
  if (next === saves) return false;
  saves = next;
  listeners.forEach((listener) => listener());
  return true;
}

/** One card at a time. Skip is client-only; the position survives the page's refreshes. */
export function BatchDeck({ cards }: { cards: readonly DeckCard[] }) {
  const router = useRouter();
  const current = useSyncExternalStore(subscribe, () => saves, () => NO_SAVES);
  const [position, setPosition] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const [hint, closeHint] = useHint();
  const openForm = useRef<HTMLFormElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const visible = cards.filter((c) => !isHidden(current, c.id, keyOf(c)));
  const index = currentIndex(visible.map((c) => c.id), position.id, position.index);
  const card = index >= 0 ? visible[index] : undefined;
  // Pin the card on screen (state adjusted during render), so a refresh does not move the user.
  if (card && (card.id !== position.id || index !== position.index)) setPosition({ id: card.id, index });

  useEffect(() => {
    record({ type: "listed", keys: cards.map(keyOf) });
  }, [cards, current]);

  /** The card goes now; the server is told behind it. A failure brings it back and says why. */
  const save = useCallback(
    (dealt: DeckCard, send: () => Promise<string | null>) => {
      const { id, company } = dealt;
      if (!record({ type: "start", id, key: keyOf(dealt) })) return false;
      // Not in a transition of ours: one that waits on the server would hold up later navigation.
      void send()
        .catch(() => "Couldn't reach ApplyOS. Try again.")
        .then((reason) => {
          if (reason === null) record({ type: "saved", id });
          else {
            record({ type: "failed", id, company, reason });
            router.refresh();
          }
        });
      return true;
    },
    [router],
  );

  const run = useCallback(
    (command: BatchCommand) => {
      if (!card) return;
      const { id, lead } = card;
      if (command === "next" || command === "prev") {
        const to = stepIndex(index, command === "next" ? 1 : -1, visible.length);
        setPosition({ id: visible[to]!.id, index: to });
        window.scrollTo({ top: 0 });
      } else if (command === "open") {
        if (lead.kind === "submit") router.push(`/applications/${id}/ready`);
        else if (lead.kind === "answer") router.push(`/applications/${id}/ask`);
        else openForm.current?.requestSubmit();
      } else if (command === "approve") {
        if (lead.kind !== "approve") return;
        const started = save(card, async () => {
          const result = await approveBatchAction(id, lead.savedAt);
          return result.ok ? null : result.error;
        });
        if (started) window.scrollTo({ top: 0 });
      } else if (window.confirm(`Discard ${card.name}? The filled form is thrown away. A saved one can be undone for a few minutes; one open in a browser cannot. If you already pressed Submit yourself, check your email.`)) {
        save(card, async () => ((await discardBatchAction(id)).ok ? null : "Couldn't discard it. It may have changed; the list will refresh."));
      }
    },
    [card, index, router, save, visible],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const typing = !!target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      const command = keyCommand({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, repeat: e.repeat, typing });
      if (!command) return;
      e.preventDefault();
      run(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [run]);

  const failures = [...current.failed].map(([id, { company, reason }]) => (
    <div key={id} className="flex items-center justify-between gap-2">
      <p role="alert" className="text-sm text-danger-ink">{company}: {reason}</p>
      <button type="button" className={buttonClass("ghost")} onClick={() => record({ type: "dismiss", id })} aria-label={`Dismiss the message about ${company}`}>Dismiss</button>
    </div>
  ));

  if (!card) {
    return (
      <>
        {failures}
        <EmptyState title="Nothing left to review.">
          <Link href="/review" className="text-link underline">Back to Review</Link>
        </EmptyState>
      </>
    );
  }

  const { lead } = card;
  const openButton = (label: string, className: string) => (
    <form ref={openForm} action={openPreparedAction} key={card.id}>
      <input type="hidden" name="id" value={card.id} />
      <button type="submit" className={className}>{label}</button>
    </form>
  );
  return (
    <div
      className="flex flex-col gap-4 max-sm:pb-32"
      onTouchStart={(e) => {
        const t = e.touches[0];
        touch.current = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const from = touch.current;
        const t = e.changedTouches[0];
        touch.current = null;
        const command = from && t ? swipeCommand(t.clientX - from.x, t.clientY - from.y) : null;
        if (!command) return;
        closeHint();
        run(command);
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <p className="text-sm text-muted" aria-live="polite">Card {index + 1} of {visible.length}</p>
          {visible.length > 1 && visible.length <= MAX_DOTS ? (
            <span aria-hidden className="flex gap-1.5">
              {visible.map((c, i) => <span key={c.id} className={`h-1.5 w-1.5 rounded-full ${i === index ? "bg-primary" : "bg-line-strong"}`} />)}
            </span>
          ) : null}
        </div>
        <RowMenu label={`More for ${card.name}`}>
          {lead.kind === "approve" ? openButton("Open & finish now", menuItemClass) : null}
          <button type="button" className={`${menuItemClass} text-danger-ink`} onClick={() => run("discard")}>Discard</button>
        </RowMenu>
      </div>
      {hint && visible.length > 1 ? (
        <p className="flex items-center justify-between gap-2 rounded-lg bg-inset py-1 pl-3 text-sm sm:hidden">
          Swipe left or right to move between forms.
          <button type="button" className={buttonClass("ghost")} onClick={closeHint}>Got it</button>
        </p>
      ) : null}
      <article key={card.id} aria-label={card.name} className={cardClass}>{card.body}</article>
      <div className="flex flex-col gap-2 sm:sticky sm:bottom-0 sm:z-10 sm:border-t sm:border-line sm:bg-page sm:py-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-10 max-sm:border-t max-sm:border-line max-sm:bg-card max-sm:p-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {failures}
        <div className="flex items-center gap-2 sm:justify-end">
          <button type="button" className={secondary} onClick={() => run("prev")} disabled={visible.length < 2}>Previous</button>
          <button type="button" className={secondary} onClick={() => run("next")} disabled={visible.length < 2}>Skip</button>
          <div className="min-w-0 max-sm:flex-1">
            {lead.kind === "approve" ? (
              <button type="button" className={primary} onClick={() => run("approve")}>Looks good</button>
            ) : lead.kind === "submit" ? (
              <Link href={`/applications/${card.id}/ready`} className={primary}>Review &amp; submit</Link>
            ) : lead.kind === "answer" ? (
              <Link href={`/applications/${card.id}/ask`} className={primary}>Answer</Link>
            ) : openButton("Open & finish", primary)}
          </div>
        </div>
        {lead.kind === "approve" ? <p className="text-xs text-muted">Looks good fills the form again. You press Submit when it&apos;s ready.</p> : null}
      </div>
      <p className="text-xs text-muted max-sm:hidden">Keys: j next · k previous · {lead.kind === "approve" ? "g looks good · " : ""}o open · d discard</p>
    </div>
  );
}
