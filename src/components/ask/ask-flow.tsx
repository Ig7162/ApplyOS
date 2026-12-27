"use client";

import { ANSWERED } from "@/domain/ending";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { getInlineFixStateAction, submitInlineFixAction, tickConsentAction } from "@/app/applications/[id]/live/inline-fix-actions";
import { sendRunSignalAction } from "@/app/applications/[id]/live/actions";
import { FIELD_KEY } from "@/components/ask/field-key";
import { GAP_LABEL, SaveOffer, saveToProfile } from "@/components/live/save-offer";
import { buttonClass } from "@/components/ui/button";
import { indexFromSearch, mergeQuestions, openCount, startIndex, type AskQuestion } from "@/domain/ask-flow";

/** `running` = finishing by itself; `over` = nothing is waiting any more. */
export type AskState = "waiting" | "prepared" | "running" | "submitted" | "over";

type Mark = { state: "saving" | "saved" | "error"; note?: string };

const POLLS = 20;
const SEARCH_OVER = 8;
const COULD_NOT = "Couldn't save. Try again, or do it in the live view.";
const TYPING = "You're typing in the browser. Try again in a moment.";

/** 16px text (no zoom on focus on a phone), 48px tall. */
const input = "!min-h-12 w-full rounded-lg border border-field bg-card px-3 py-2.5 text-base text-ink placeholder:text-faint disabled:opacity-60";
const big = (variant: "primary" | "secondary" | "ghost", extra = "") => buttonClass(variant, `!min-h-12 !text-base ${extra}`);
const choice = "flex !min-h-14 w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-base disabled:opacity-60";
const chosen = (on: boolean) => `${choice} ${on ? "border-accent bg-indigo font-semibold text-indigo-ink" : "border-line-strong bg-card"}`;

/** Keeps the screen inside what the on-screen keyboard leaves visible. */
function useVisibleHeight(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const fit = () => {
      ref.current?.style.setProperty("--vvh", `${vv.height}px`);
      ref.current?.style.setProperty("--vvt", `${vv.offsetTop}px`);
      // With the keyboard up the room goes to the question and its box.
      ref.current?.toggleAttribute("data-tight", vv.height < 500);
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) focused.scrollIntoView({ block: "nearest" });
    };
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
    };
  }, [ref]);
}

/** The picture of this part of the page. A signed link expires, so a failed load takes the newest one. */
function Crop({ src, latest, label }: { src: string; latest: string | undefined; label: string }) {
  const [shown, setShown] = useState(src);
  const [large, setLarge] = useState(false);
  const [gone, setGone] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!large) return;
    close.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && setLarge(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [large]);
  if (gone) return null;
  const failed = () => (latest && latest !== shown ? setShown(latest) : setGone(true));
  const alt = `The form where it asks: ${label}`;
  return (
    <>
      {/* A fixed height, so nothing moves when the picture arrives. White: it is a picture of a web page. */}
      <button type="button" onClick={() => setLarge(true)} className="relative block h-40 w-full shrink-0 overflow-hidden rounded-lg border border-line bg-white" aria-label="Enlarge the picture of the form">
        {/* eslint-disable-next-line @next/next/no-img-element -- a signed, private, short-lived link */}
        <img src={shown} alt={alt} onError={failed} className="size-full object-contain" />
        <span aria-hidden className="absolute bottom-1.5 right-1.5 rounded-md bg-black/70 px-2 py-1 text-xs text-white">Tap to enlarge</span>
      </button>
      {large ? (
        <div role="dialog" aria-modal="true" aria-label="Picture of the form" className="fixed inset-0 z-[70] flex flex-col bg-black pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
          <div className="flex min-h-0 flex-1 touch-pan-x touch-pan-y touch-pinch-zoom overflow-auto p-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={shown} alt={alt} className="m-auto w-[170%] max-w-none bg-white" />
          </div>
          <button ref={close} type="button" onClick={() => setLarge(false)} className="m-3 !min-h-12 rounded-lg border border-white/40 text-base font-medium text-white">Close</button>
        </div>
      ) : null}
    </>
  );
}

export function AskFlow({ applicationId, company, role, questions, state, reason, gate, initialIndex, nextHref, finish, task, saves = {}, demo = false, returns = false }: {
  applicationId: string;
  company: string;
  role: string;
  questions: AskQuestion[];
  state: AskState;
  reason: string | null;
  /** Why it stopped, when there is no question to answer (CAPTCHA, sign-in). */
  gate?: string | null;
  initialIndex?: number;
  nextHref: string | null;
  /** Prepared, and it carries on by itself once everything asked here is answered. */
  returns?: boolean;
  /** "Open & finish" of a prepared application. */
  finish?: ReactNode;
  /** Which questions have a place in the profile, by label. */
  saves?: Record<string, { gap: boolean }>;
  /** The Workday account question. */
  task?: ReactNode;
  demo?: boolean;
}) {
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(questions);
  const [seen, setSeen] = useState(questions);
  if (seen !== questions) {
    setSeen(questions);
    setShown(mergeQuestions(shown, questions));
  }
  const [index, setIndex] = useState(initialIndex ?? startIndex(questions));
  const [drafts, setDrafts] = useState<Record<string, string[]>>({});
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [search, setSearch] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [keep, setKeep] = useState<Record<string, boolean>>({});
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const at = useRef(index);
  useEffect(() => {
    at.current = index;
  }, [index]);
  useVisibleHeight(root);

  const total = shown.length;
  const q = shown[index];
  const statusOf = (x: AskQuestion) => (marks[x.label]?.state === "saved" ? ("saved" as const) : x.status);
  const left = openCount(shown.map((x) => ({ ...x, status: statusOf(x) })));
  const live = state === "waiting" || state === "running";

  // While the run is live the page can change: re-read it, without moving what is on screen.
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [live, router]);

  // Each question is its own history entry, so the phone's back button goes to the one before.
  useEffect(() => {
    const back = () => {
      setIndex(indexFromSearch(window.location.search, startIndex(seen), total));
      setSearch("");
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [seen, total]);

  function go(next: number) {
    const to = Math.max(0, Math.min(total, next));
    if (to === at.current) return;
    at.current = to;
    window.history.pushState(null, "", `?q=${to + 1}`);
    setIndex(to);
    setSearch("");
    root.current?.querySelector("main")?.scrollTo(0, 0);
  }

  async function save(question: AskQuestion, values: string[]) {
    const here = at.current;
    const mark = (m: Mark) => setMarks((all) => ({ ...all, [question.label]: m }));
    setDrafts((all) => ({ ...all, [question.label]: values }));
    mark({ state: "saving" });
    try {
      const sent = question.control.type === "consent"
        ? await tickConsentAction(applicationId, question.label, question.text)
        : await submitInlineFixAction(applicationId, question.label, values);
      if (!sent.ok) return mark({ state: "error", note: sent.error });
      // Only what the user ticked for this very question.
      setUnsaved(keep[question.label] && question.control.type !== "consent" ? await saveToProfile(applicationId, question.label, values) : null);
      let result: Awaited<ReturnType<typeof getInlineFixStateAction>> = sent.saved ? "FILLED" : "PENDING";
      for (let i = 0; i < POLLS && result === "PENDING"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, i === 0 ? 400 : 1000));
        result = await getInlineFixStateAction(applicationId, question.label, sent.at);
      }
      if (result !== "FILLED") {
        return mark({ state: "error", note: result === "BUSY" ? TYPING : result === "FAILED" ? COULD_NOT : "No answer from the form yet. Check the live view." });
      }
      mark({ state: "saved" });
      router.refresh();
      // Moves on by itself, unless the user already has.
      setTimeout(() => at.current === here && go(here + 1), 600);
    } catch {
      mark({ state: "error", note: COULD_NOT });
    }
  }

  async function carryOn() {
    setResuming(true);
    setSaid(null);
    const r = await sendRunSignalAction(applicationId, "RESUME").catch(() => ({ ok: false as const, error: "Couldn't reach ApplyOS. Try again." }));
    if (r.ok) setSaid("Carrying on. You'll be told when it's filled.");
    else {
      setResuming(false);
      setSaid(("error" in r && r.error) || "Couldn't do that. Try again.");
    }
    router.refresh();
  }

  /** One tap away from any question: the whole form, at this field. */
  const liveHref = `/applications/${applicationId}/live?view=browser`;
  const remember = () => {
    try {
      if (q) window.sessionStorage.setItem(FIELD_KEY, q.label);
    } catch {
      // Private browsing: the live view just opens at the first field.
    }
  };
  const openLive = (variant: "primary" | "secondary" | "ghost", label = "Open live view", extra = "") =>
    state === "waiting" ? (
      <Link href={liveHref} onClick={remember} className={big(variant, extra)}>{label}</Link>
    ) : null;

  const mark = q ? marks[q.label] : undefined;
  const status = q ? statusOf(q) : "saved";
  const values = q ? (drafts[q.label] ?? q.value) : [];
  const saving = mark?.state === "saving";
  const locked = saving || demo || state === "running" || state === "submitted" || state === "over";
  const note = mark?.state === "error" ? mark.note : status === "failed" ? COULD_NOT : status === "busy" ? TYPING : null;
  const typed = q?.control.type === "input" || q?.control.type === "multi";
  const changed = q ? drafts[q.label] !== undefined && JSON.stringify(drafts[q.label]) !== JSON.stringify(q.value) && mark?.state !== "saved" : false;
  const filled = values.some((v) => v.trim() !== "");
  const needsSave = typed && filled && (changed || status !== "saved");
  const draft = (v: string[]) => {
    if (!q) return;
    setDrafts((all) => ({ ...all, [q.label]: v }));
    setMarks((all) => {
      const rest = { ...all };
      delete rest[q.label];
      return rest;
    });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (q && needsSave && !locked) void save(q, values);
  };

  function control(question: AskQuestion) {
    const c = question.control;
    if (c.type === "buttons") {
      const searchable = c.options.length > SEARCH_OVER;
      const options = searchable ? c.options.filter((o) => o.toLowerCase().includes(search.trim().toLowerCase())) : c.options;
      const pair = c.options.length === 2 && c.options.every((o) => o.length <= 12);
      return (
        <div className="flex flex-col gap-2">
          {searchable ? <input type="search" className={input} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${c.options.length} options`} aria-label="Search the options" enterKeyHint="search" /> : null}
          <div role="group" aria-labelledby="ask-question" className={pair ? "grid grid-cols-2 gap-2" : "flex flex-col gap-2"}>
            {options.map((o) => {
              const on = values[0] === o;
              return (
                <button key={o} type="button" aria-pressed={on} disabled={locked} onClick={() => void save(question, [o])} className={`${chosen(on)} ${pair ? "justify-center" : ""}`}>
                  {o}
                </button>
              );
            })}
          </div>
          {options.length === 0 ? <p className="text-sm text-muted">Nothing matches.</p> : null}
        </div>
      );
    }
    if (c.type === "multi") {
      const searchable = c.options.length > SEARCH_OVER;
      const options = searchable ? c.options.filter((o) => o.toLowerCase().includes(search.trim().toLowerCase())) : c.options;
      return (
        <fieldset className="flex flex-col gap-2" disabled={locked}>
          <legend className="sr-only">{question.text}</legend>
          <p className="text-sm text-muted">Pick all that apply{values.length > 0 ? ` · ${values.length} picked` : ""}</p>
          {searchable ? <input type="search" className={input} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${c.options.length} options`} aria-label="Search the options" /> : null}
          {options.map((o) => {
            const on = values.includes(o);
            return (
              <label key={o} className={chosen(on)}>
                <input type="checkbox" className="size-5 shrink-0 accent-[var(--accent)]" checked={on} onChange={(e) => draft(e.target.checked ? [...values, o] : values.filter((v) => v !== o))} />
                <span className="min-w-0 break-words">{o}</span>
              </label>
            );
          })}
        </fieldset>
      );
    }
    if (c.type === "input") {
      const shared = { "aria-labelledby": "ask-question", className: input, disabled: locked, value: values[0] ?? "", maxLength: 2000 } as const;
      if (c.input === "textarea") return <textarea {...shared} rows={5} onChange={(e) => draft([e.target.value])} />;
      return (
        <input
          {...shared}
          type={c.input === "text" ? "text" : c.input}
          inputMode={c.numeric ? "decimal" : undefined}
          enterKeyHint="done"
          {...(c.input === "url" ? { placeholder: "https://" } : {})}
          onChange={(e) => draft([e.target.value])}
        />
      );
    }
    if (c.type === "consent") {
      // The whole wording is the question above; nothing is ticked until this exact tap.
      return status === "saved" ? (
        <p className="rounded-lg bg-success p-4 text-base text-success-ink">Ticked on this form.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted">Read the whole statement above. This ticks the box on this one form only.</p>
          <button type="button" disabled={locked} onClick={() => void save(question, [])} className={big("primary", "w-full !min-h-14")}>
            {saving ? "Ticking…" : "I agree - tick this box"}
          </button>
        </div>
      );
    }
    if (c.type === "blocked") {
      return (
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-card p-4">
          <p className="text-base">{c.why}</p>
          {saves[question.label]?.gap && !demo ? <p className="text-sm text-muted">{GAP_LABEL}. <Link href="/setup" className="text-link underline">Add it there</Link> for next time.</p> : null}
          {openLive("primary", "Open live view", "w-full") ?? finish}
          {c.link ? <Link href={c.link.href} className="inline-flex !min-h-12 items-center text-base text-link underline">{c.link.label}</Link> : null}
        </div>
      );
    }
    return <p className="rounded-lg bg-success p-4 text-base text-success-ink">Answered on the form.</p>;
  }

  const nextJob = nextHref ? <Link href={nextHref} className={big("secondary", "w-full")}>Next job that needs you</Link> : null;

  function end() {
    let title = "All set";
    let line: string | null = null;
    let action: ReactNode = null;
    if (state === "submitted") title = "Submitted";
    else if (state === "over") [title, line] = ["Nothing to answer here", "This application isn't waiting for you any more."];
    else if (state === "running") [title, line] = [ANSWERED, "It's finishing by itself. You'll be told if it needs you again."];
    else if (total === 0 && (gate || task)) {
      [title, line] = ["Needs you on the page", gate ?? null];
      action = openLive("primary", "Open live view", "w-full") ?? finish;
    } else if (left > 0) {
      [title, line] = [`${left} left to answer`, "You skipped some. They're still waiting."];
      action = <button type="button" className={big("primary", "w-full")} onClick={() => go(startIndex(shown.map((x) => ({ ...x, status: statusOf(x) }))))}>Go back to them</button>;
    } else if (state === "prepared" && returns && total > 0) {
      [title, line] = [ANSWERED, "It fills the form again and carries on. You'll be told when it needs you or is filled."];
    } else if (state === "prepared") {
      line = "Open it to refill the form with your answers, then finish and submit.";
      action = finish;
    } else if (reason === "FINAL_REVIEW") {
      line = "The form is filled. Check it, then submit.";
      action = <Link href={`/applications/${applicationId}/ready`} className={big("primary", "w-full")}>Review and submit</Link>;
    } else {
      line = "ApplyOS can carry on from here.";
      action = <button type="button" className={big("primary", "w-full")} disabled={resuming || demo} onClick={() => void carryOn()}>Continue</button>;
    }
    return (
      <div className="flex flex-col gap-4 py-8 text-center">
        <h2 className="text-2xl font-semibold">{title}</h2>
        {line ? <p className="text-base text-muted">{line}</p> : null}
        {task}
        {said ? <p role="status" className="text-base">{said}</p> : null}
        <div className="flex flex-col gap-3 [&_form]:w-full [&_form_button]:!min-h-12 [&_form_button]:!text-base">
          {action}
          {nextJob}
          <Link href="/review" className={big("ghost", "w-full")}>Back to Review</Link>
        </div>
      </div>
    );
  }

  return (
    <div ref={root} className="group flex flex-col bg-page max-sm:fixed max-sm:inset-x-0 max-sm:top-[var(--vvt,0px)] max-sm:z-[60] max-sm:h-[var(--vvh,100dvh)] sm:mx-auto sm:w-full sm:max-w-xl sm:py-6">
      <header className="flex shrink-0 flex-col gap-2 border-b border-line px-4 pb-3 pt-[max(0.5rem,env(safe-area-inset-top))] sm:border-0">
        <div className="flex items-center justify-between gap-2">
          <Link href="/review" className="inline-flex !min-h-12 items-center text-base text-link">‹ Review</Link>
          {q ? <p className="font-mono text-sm text-muted" aria-live="polite">{index + 1} of {total}</p> : null}
          {state === "waiting" ? (
            <Link href={liveHref} onClick={remember} className="inline-flex !min-h-12 items-center text-base text-link">Live view</Link>
          ) : (
            <Link href={`/applications/${applicationId}/live?view=browser`} className="inline-flex !min-h-12 items-center text-base text-link">Details</Link>
          )}
        </div>
        <h1 className="line-clamp-2 text-sm font-medium group-data-[tight]:sr-only">{company} <span className="font-normal text-muted">· {role}</span></h1>
        {total > 0 ? (
          <div aria-hidden className="h-1 overflow-hidden rounded-full bg-track">
            <div className="h-1 bg-primary" style={{ width: `${((total - left) / total) * 100}%` }} />
          </div>
        ) : null}
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {q ? (
          <form id="ask-form" onSubmit={submit} className="flex flex-col gap-4">
            <h2 id="ask-question" className={`whitespace-pre-line break-words font-semibold leading-snug ${q.text.length > 160 ? "text-base" : "text-[1.375rem]"}`}>{q.text}</h2>
            {q.help ? <p className="whitespace-pre-line break-words text-sm text-muted">{q.help}</p> : null}
            {q.note ? <p className="text-sm text-warn-ink">{q.note}</p> : null}
            {q.crop ? <Crop key={q.label} src={q.crop} latest={questions.find((x) => x.label === q.label)?.crop} label={q.text} /> : null}
            {saves[q.label] && status !== "saved" && !demo && q.control.type !== "consent" && q.control.type !== "blocked" ? (
              <SaveOffer checked={keep[q.label] === true} onChange={(on) => setKeep((all) => ({ ...all, [q.label]: on }))} gap={saves[q.label]!.gap} disabled={locked} />
            ) : null}
            {unsaved ? <p role="alert" className="text-sm text-warn-ink">{unsaved}</p> : null}
            {control(q)}
            <div role="status" className="min-h-6 text-base">
              {saving ? <p className="text-muted">{state === "prepared" ? "Saving…" : "Filling it in…"}</p> : null}
              {!saving && !changed && status === "saved" && q.control.type !== "none" && q.control.type !== "consent" ? <p className="font-medium text-success-ink">✓ Saved</p> : null}
              {!saving && note ? (
                <div className="flex flex-col gap-2">
                  <p role="alert" className="font-medium text-danger-ink">{note}</p>
                  {q.control.type === "blocked" ? null : openLive("secondary", "Open live view", "self-start")}
                </div>
              ) : null}
            </div>
          </form>
        ) : (
          end()
        )}
      </main>

      {q ? (
        <nav aria-label="Questions" className="flex shrink-0 items-center gap-2 border-t border-line bg-card px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:border-0 sm:bg-transparent">
          <button type="button" className={big("secondary", "min-w-20")} disabled={index === 0} onClick={() => go(index - 1)}>Back</button>
          {status !== "saved" ? <button type="button" className={big("ghost")} onClick={() => go(index + 1)}>Skip for now</button> : null}
          {needsSave ? (
            <button type="submit" form="ask-form" className={big("primary", "ml-auto min-w-28")} disabled={locked}>{saving ? "Saving…" : "Save"}</button>
          ) : (
            <button type="button" className={big(status === "saved" ? "primary" : "secondary", "ml-auto min-w-28")} disabled={status !== "saved"} onClick={() => go(index + 1)}>Next</button>
          )}
        </nav>
      ) : null}
    </div>
  );
}
