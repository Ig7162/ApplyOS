"use client";

/** One question per screen, phone first. The server decides what each card is and who it goes to. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { getInlineFixStateAction } from "@/app/applications/[id]/live/inline-fix-actions";
import { answerDeckAction, getDeckProgressAction, tickDeckAction, type DeckProgress, type DeckSent } from "@/app/review/questions/actions";
import { FixControl } from "@/components/live/inline-fix";
import { SaveOffer } from "@/components/live/save-offer";
import { BUTTONS_MAX, KeyHint, OptionButtons } from "@/components/review/option-buttons";
import { numberPick, showsNumbers } from "@/domain/answer-chips";
import { QuestionList } from "@/components/review/question-list";
import { buttonClass } from "@/components/ui/button";
import type { DeckCardView, DeckView, DeckWallView } from "@/lib/deck-view";

type Mark = { state: "saving" | "saved" | "error"; note?: string };

const POLLS = 20;
const COULD_NOT = "Couldn't save. Try again, or do it on the form.";
const big = (variant: "primary" | "secondary" | "ghost", extra = "") => buttonClass(variant, `!min-h-12 !text-base ${extra}`);
const jobs = (n: number, one: string, many: string) => `${n} ${n === 1 ? `job ${one}` : `jobs ${many}`}`;

/** Keeps the order the user is walking through: newer content by id, new cards at the end. */
export function mergeCards(shown: readonly DeckCardView[], next: readonly DeckCardView[]): DeckCardView[] {
  const fresh = new Map(next.map((c) => [c.id, c]));
  const known = new Set(shown.map((c) => c.id));
  return [...shown.map((c) => fresh.get(c.id) ?? c), ...next.filter((c) => !known.has(c.id))];
}

/** Sign-ins, checks and notices: not questions. */
export function Walls({ walls }: { walls: DeckWallView[] }) {
  if (walls.length === 0) return null;
  return (
    <section aria-labelledby="walls-title" className="flex flex-col gap-3 text-left">
      <h2 id="walls-title" className="text-sm font-semibold">Needs you on the site</h2>
      {walls.map((w) => (
        <div key={w.site} className="rounded-xl border border-line bg-card">
          <h3 className="border-b border-line px-4 py-2 font-mono text-xs text-muted">{w.site}</h3>
          <ul className="divide-y divide-line">
            {w.jobs.map((j) => (
              <li key={j.applicationId} className="flex items-center justify-between gap-3 px-4 py-3">
                <p className="min-w-0 break-words text-sm">
                  {j.company} <span className="text-muted">· {j.role}</span>
                  <span className="block text-xs text-muted">{j.why}</span>
                </p>
                <Link href={j.href} className={buttonClass("secondary", "shrink-0")}>Open</Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

const TO_REVIEW = { href: "/review", label: "Review" };

/** `back`: where the deck was opened from, when not Review. */
export function QuestionDeck({ view, back = TO_REVIEW }: { view: DeckView; back?: { href: string; label: string } }) {
  const router = useRouter();
  const [seen, setSeen] = useState(view.cards);
  const [shown, setShown] = useState(view.cards);
  if (seen !== view.cards) {
    setSeen(view.cards);
    setShown(mergeCards(shown, view.cards));
  }
  const [index, setIndex] = useState(0);
  const [listed, setListed] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [keep, setKeep] = useState<Record<string, boolean>>({});
  const [touched, setTouched] = useState<string[]>([]);
  const [progress, setProgress] = useState<DeckProgress | null>(null);

  const total = shown.length;
  const card = shown[index];
  // Questions are counted as the banner on Review counts them; what only the form can take is counted apart.
  const alike = shown.map((c) => (c.type === "form") === (card?.type === "form"));
  const place = `${card?.type === "form" ? "On the form: " : ""}${alike.slice(0, index + 1).filter(Boolean).length} of ${alike.filter(Boolean).length}`;
  const ended = card === undefined;
  const demo = view.demo;

  // The end screen is live: what the answers set going.
  useEffect(() => {
    if (!ended) return;
    let stopped = false;
    const read = () => {
      router.refresh();
      if (touched.length === 0) return;
      getDeckProgressAction(touched).then((p) => !stopped && setProgress(p), () => undefined);
    };
    read();
    const t = setInterval(read, 5000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [ended, touched, router]);

  const mark = (id: string, m: Mark) => setMarks((all) => ({ ...all, [id]: m }));
  const go = (to: number) => setIndex(Math.max(0, Math.min(total, to)));

  /** A running form says later whether it took the answer; a refusal comes back as its own card. */
  async function watch(id: string, sent: DeckSent[]) {
    for (const s of sent) {
      let result: Awaited<ReturnType<typeof getInlineFixStateAction>> = "PENDING";
      for (let i = 0; i < POLLS && result === "PENDING"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, i === 0 ? 400 : 1000));
        result = await getInlineFixStateAction(s.applicationId, s.label, s.at).catch(() => "PENDING" as const);
      }
      if (result === "FAILED") mark(id, { state: "error", note: `The site didn't accept it at ${s.company}.` });
      if (result === "BUSY") mark(id, { state: "error", note: `You're typing in the browser at ${s.company}. Try again in a moment.` });
      router.refresh();
    }
  }

  async function save(question: DeckCardView, values: string[]) {
    const here = index;
    mark(question.id, { state: "saving" });
    try {
      const remember = keep[question.id] === true;
      let result = question.type === "consent" ? await tickDeckAction(question.id) : await answerDeckAction(question.id, values, { remember });
      if (!result.ok && "replace" in result) {
        const replace = window.confirm(`Replace your saved ${result.replace.name} (${result.replace.current})?`);
        result = await answerDeckAction(question.id, values, { remember: replace, replace });
      }
      if (!result.ok) return mark(question.id, { state: "error", note: "error" in result ? result.error : COULD_NOT });
      const took = result.touched;
      setTouched((all) => [...new Set([...all, ...took])]);
      mark(question.id, result.left.length > 0 ? { state: "saved", note: `${result.left.join(", ")} still ${result.left.length === 1 ? "needs" : "need"} you on the form.` } : { state: "saved" });
      router.refresh();
      void watch(question.id, result.sent);
      if (result.left.length === 0) setIndex((at) => (at === here ? here + 1 : at));
    } catch {
      mark(question.id, { state: "error", note: COULD_NOT });
    }
  }

  const skipped = shown.findIndex((c) => c.type !== "form" && marks[c.id]?.state !== "saved");
  const onForm = shown.filter((c) => c.type === "form").length;
  const wallJobs = view.walls.reduce((n, w) => n + w.jobs.length, 0);
  const finishing = progress ? progress.finishing : view.finishing;

  const current = card ? marks[card.id] : undefined;
  const values = card ? (drafts[card.id] ?? []) : [];
  const saving = current?.state === "saving";
  const done = current?.state === "saved";
  const locked = saving || done || demo;
  const filled = values.some((v) => v.trim() !== "");
  // What the number keys stand for on this card: its buttons, else its chips.
  const answerable = card !== undefined && (card.type === "answer" || card.type === "fact");
  const buttons = answerable && card.input === "select" && card.options.length <= BUTTONS_MAX;
  const keyed = !answerable || listed || locked ? [] : buttons ? card.options : (card.chips ?? []);
  const keyedId = card?.id ?? "";
  const keys = keyed.join("\n");
  useEffect(() => {
    if (!keys) return;
    const pick = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return;
      if ((e.target as Element | null)?.closest("input, textarea, select, [contenteditable], dialog")) return;
      const chosen = numberPick(e.key, keys.split("\n"));
      if (chosen !== null) setDrafts((all) => ({ ...all, [keyedId]: [chosen] }));
    };
    window.addEventListener("keydown", pick);
    return () => window.removeEventListener("keydown", pick);
  }, [keys, keyedId]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!card || locked) return;
    if (card.type === "consent") void save(card, []);
    else if (card.type !== "form" && filled) void save(card, values);
  };

  return (
    <div className="flex flex-col bg-page max-sm:fixed max-sm:inset-0 max-sm:z-[60] max-sm:h-dvh sm:mx-auto sm:w-full sm:max-w-xl sm:py-6">
      <header className="flex shrink-0 flex-col gap-2 border-b border-line px-4 pb-3 pt-[max(0.5rem,env(safe-area-inset-top))] sm:border-0">
        <div className="flex items-center justify-between gap-2">
          <Link href={back.href} className="inline-flex !min-h-12 items-center text-base text-link">‹ {back.label}</Link>
          {card ? (
            <button type="button" aria-expanded={listed} onClick={() => setListed(!listed)} className="inline-flex !min-h-12 items-center gap-1.5 px-2 text-base text-link">
              {listed ? "Back to the question" : <><span className="font-mono text-sm" aria-live="polite">{place}</span> See all</>}
            </button>
          ) : null}
          {card ? <Link href={back.href} className="inline-flex !min-h-12 items-center text-base text-link">Not now</Link> : <span />}
        </div>
        {total > 0 ? (
          <div aria-hidden className="h-1 overflow-hidden rounded-full bg-track">
            <div className="h-1 bg-primary" style={{ width: `${(Math.min(index, total) / total) * 100}%` }} />
          </div>
        ) : null}
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {card && listed ? (
          <QuestionList cards={shown} saved={(id) => marks[id]?.state === "saved"} current={index} onOpen={(to) => { go(to); setListed(false); }} />
        ) : card ? (
          <form id="deck-form" key={card.id} onSubmit={submit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <p className="break-words text-sm font-medium text-muted">{card.reach}{card.role ? ` · ${card.role}` : ""}</p>
              {card.also ? <p className="break-words text-sm text-muted">{card.also}</p> : null}
              <h1 id="deck-question" className={`whitespace-pre-line break-words font-semibold leading-snug ${card.title.length > 160 ? "text-base" : "text-[1.375rem]"}`}>{card.title}</h1>
              {card.type === "form" || card.type === "consent" ? null : <p className="text-sm text-muted">{card.offer && card.scope === "later" ? "Kept for forms that ask it in these words. Tick below to save it for other wordings too." : card.keeps}</p>}
              {card.help ? <p className="whitespace-pre-line break-words text-sm text-muted">{card.help}</p> : null}
              {card.wordings.length > 1 ? <p className="text-sm text-muted">Asked as: {card.wordings.join(" · ")}</p> : null}
              {card.note ? <p className="text-sm text-warn-ink">{card.note}</p> : null}
              {card.mixed ? <p className="text-sm text-muted">These forms offer different choices. One that has no match stays open.</p> : null}
            </div>

            {(card.type === "answer" || card.type === "fact") && card.input === "select" && card.options.length <= BUTTONS_MAX ? (
              <OptionButtons options={card.options} value={values[0]} onPick={(o) => setDrafts((all) => ({ ...all, [card.id]: [o] }))} labelledBy="deck-question" disabled={locked} />
            ) : card.type === "answer" || card.type === "fact" ? (
              <FixControl
                fix={{ input: card.input, options: card.options }}
                label={card.title}
                values={values}
                onChange={(v) => setDrafts((all) => ({ ...all, [card.id]: v }))}
                disabled={locked}
              />
            ) : null}
            {!buttons && card.chips && !done ? (
              <div role="group" aria-label="Your saved answers" className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted">Saved before:</span>
                {card.chips.map((chip, i) => (
                  <button
                    key={chip}
                    type="button"
                    aria-pressed={values[0] === chip}
                    disabled={locked}
                    onClick={() => setDrafts((all) => ({ ...all, [card.id]: [chip] }))}
                    className="min-h-11 max-w-full break-words rounded-full border border-line-strong px-4 py-2 text-left text-sm disabled:opacity-60 aria-pressed:border-accent aria-pressed:bg-indigo aria-pressed:text-indigo-ink"
                  >
                    {showsNumbers(card.chips!) ? <KeyHint n={i + 1} /> : null}
                    {chip}
                  </button>
                ))}
              </div>
            ) : null}
            {card.type === "consent" ? <p className="text-sm text-muted">Read the whole statement above. This ticks the box on this one form only.</p> : null}
            {card.type === "form" ? (
              <div className="flex flex-col gap-3 rounded-lg border border-line bg-card p-4">
                <p className="text-base">{card.why}</p>
                {card.formHref ? <Link href={card.formHref} className={big("primary", "w-full")}>Do this one on the form</Link> : null}
                {card.link ? <Link href={card.link.href} className="inline-flex !min-h-12 items-center text-base text-link underline">{card.link.label}</Link> : null}
              </div>
            ) : null}
            {card.offer && !done && !demo ? (
              <SaveOffer checked={keep[card.id] === true} onChange={(on) => setKeep((all) => ({ ...all, [card.id]: on }))} gap={card.offer.gap} disabled={locked} />
            ) : null}

            <div role="status" className="min-h-6 text-base">
              {demo ? <p className="text-muted">Answering is off in demo mode.</p> : null}
              {saving ? <p className="text-muted">Saving…</p> : null}
              {done ? <p className="font-medium text-success-ink">✓ Saved</p> : null}
              {current?.note ? <p role="alert" className={done ? "text-sm text-warn-ink" : "font-medium text-danger-ink"}>{current.note}</p> : null}
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-4 py-6 text-center">
            <h1 className="text-2xl font-semibold">
              {skipped >= 0 ? "Some are still open" : total === 0 ? "Nothing to answer" : "That's every question"}
            </h1>
            <div role="status" className="flex flex-col gap-1 text-base">
              {finishing > 0 ? <p>{jobs(finishing, "is finishing by itself", "are finishing by themselves")}</p> : null}
              {progress && progress.ready > 0 ? <p>{jobs(progress.ready, "is filled and ready for your look", "are filled and ready for your look")}</p> : null}
              {progress && progress.submitted > 0 ? <p>{jobs(progress.submitted, "was submitted", "were submitted")}</p> : null}
              {wallJobs > 0 ? <p className="text-muted">{jobs(wallJobs, "still needs you on the site", "still need you on the site")}</p> : null}
              {onForm > 0 ? <p className="text-muted">{onForm === 1 ? "1 question has" : `${onForm} questions have`} to be done on the form.</p> : null}
            </div>
            {skipped >= 0 ? <button type="button" className={big("primary")} onClick={() => go(skipped)}>Go back to them</button> : null}
            <Link href={back.href} className={big(skipped >= 0 ? "ghost" : "primary")}>Back to {back.label}</Link>
            <Walls walls={view.walls} />
          </div>
        )}
      </main>

      {card && !listed ? (
        <nav aria-label="Questions" className="flex shrink-0 items-center gap-2 border-t border-line bg-card px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:border-0 sm:bg-transparent">
          <button type="button" className={big("secondary", "min-w-20")} disabled={index === 0} onClick={() => go(index - 1)}>Back</button>
          {!done ? <button type="button" className={big("ghost")} onClick={() => go(index + 1)}>Skip</button> : null}
          {done || card.type === "form" ? (
            <button type="button" className={big(done ? "primary" : "secondary", "ml-auto min-w-28")} onClick={() => go(index + 1)}>Next</button>
          ) : (
            <button type="submit" form="deck-form" className={big("primary", "ml-auto min-w-28")} disabled={locked || (card.type !== "consent" && !filled)}>
              {card.type === "consent" ? "I agree - tick this box" : card.type === "fact" ? "Save and use" : "Save"}
            </button>
          )}
        </nav>
      ) : null}
    </div>
  );
}
