"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { discardBatchAction } from "@/app/review/batch/actions";
import { openPreparedAction } from "@/app/review/actions";
import { currentIndex, keyCommand, stepIndex, swipeCommand, type BatchCommand } from "@/domain/batch-review";

export interface DeckCard {
  id: string;
  kind: "waiting" | "prepared";
  name: string;
  /** Server-rendered card body. */
  body: ReactNode;
}

const primary = "tap rounded-md bg-zinc-900 px-3 py-2 text-center text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-50 dark:text-black max-sm:w-full max-sm:justify-center";
const secondary = "tap rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-zinc-700 max-sm:justify-center";

/** One card at a time. Skip is client-only; the position survives the page's refreshes. */
export function BatchDeck({ cards }: { cards: readonly DeckCard[] }) {
  const router = useRouter();
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [position, setPosition] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const openForm = useRef<HTMLFormElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const visible = cards.filter((c) => !gone.has(c.id));
  const index = currentIndex(visible.map((c) => c.id), position.id, position.index);
  const card = index >= 0 ? visible[index] : undefined;
  // Pin the card on screen (state adjusted during render), so a refresh does not move the user.
  if (card && (card.id !== position.id || index !== position.index)) setPosition({ id: card.id, index });

  const run = useCallback(
    (command: BatchCommand) => {
      if (!card) return;
      if (command === "next" || command === "prev") {
        const to = stepIndex(index, command === "next" ? 1 : -1, visible.length);
        setError(null);
        setPosition({ id: visible[to]!.id, index: to });
        window.scrollTo({ top: 0 });
      } else if (command === "open") {
        if (card.kind === "prepared") openForm.current?.requestSubmit();
        else router.push(`/applications/${card.id}/live`);
      } else if (!pending && window.confirm(`Discard ${card.name}? The filled form is thrown away. If you already pressed Submit yourself, check your email.`)) {
        const id = card.id;
        setError(null);
        startTransition(async () => {
          const { ok } = await discardBatchAction(id);
          if (ok) setGone((before) => new Set(before).add(id));
          else setError("Couldn't discard it. It may have changed; the list will refresh.");
          router.refresh();
        });
      }
    },
    [card, index, pending, router, visible],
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

  if (!card) {
    return (
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Nothing left to review. <Link href="/review" className="underline">Back to Review</Link>
      </p>
    );
  }

  return (
    <div
      className="flex flex-col gap-4 max-sm:pb-40"
      onTouchStart={(e) => {
        const t = e.touches[0];
        touch.current = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const from = touch.current;
        const t = e.changedTouches[0];
        touch.current = null;
        const command = from && t ? swipeCommand(t.clientX - from.x, t.clientY - from.y) : null;
        if (command) run(command);
      }}
    >
      <p className="text-sm text-zinc-500" aria-live="polite">{index + 1} of {visible.length}</p>
      <article key={card.id} aria-label={card.name}>{card.body}</article>
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-10 max-sm:grid max-sm:grid-cols-3 max-sm:border-t max-sm:border-zinc-200 max-sm:bg-background max-sm:p-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-sm:dark:border-zinc-800">
        <div className="max-sm:col-span-3">
          {card.kind === "prepared" ? (
            <form ref={openForm} action={openPreparedAction} key={card.id}>
              <input type="hidden" name="id" value={card.id} />
              <button type="submit" className={primary}>Open &amp; finish</button>
            </form>
          ) : (
            <Link href={`/applications/${card.id}/live`} className={`${primary} flex`}>Open live view</Link>
          )}
        </div>
        <button type="button" className={secondary} onClick={() => run("prev")} disabled={visible.length < 2}>Previous</button>
        <button type="button" className={secondary} onClick={() => run("next")} disabled={visible.length < 2}>Skip</button>
        <button type="button" className={`${secondary} text-red-600`} onClick={() => run("discard")} disabled={pending}>Discard</button>
      </div>
      <p className="text-xs text-zinc-500 max-sm:hidden">Keys: j next · k previous · o open · d discard</p>
    </div>
  );
}
