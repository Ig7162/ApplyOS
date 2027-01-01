"use client";

/** Cmd+K / Ctrl+K: pages, the user's applications and matched jobs. A native dialog holds focus and closes on Escape. */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { fieldClass } from "@/components/ui/field";
import { moveActive, searchTerm, type SearchHit } from "@/domain/search";
import { matchPages } from "./pages";

const OPEN = "applyos:search";
const DEBOUNCE_MS = 200;

export const openSearch = () => window.dispatchEvent(new Event(OPEN));

const never = () => () => undefined;
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

export function SearchTrigger({ className, compact = false }: { className: string; compact?: boolean }) {
  const mac = useSyncExternalStore(never, isMac, () => false);
  return (
    <button type="button" onClick={openSearch} aria-label="Search" className={className}>
      {compact ? (
        <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          <path d="M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4" />
        </svg>
      ) : (
        <>
          <span>Search</span>
          <kbd aria-hidden className="font-mono text-xs text-faint">{mac ? "⌘K" : "Ctrl K"}</kbd>
        </>
      )}
    </button>
  );
}

export function SearchBox() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  /** The answer for one term, so a late one is never shown under newer words. */
  const [found, setFound] = useState<{ q: string; hits: SearchHit[] | null }>({ q: "", hits: [] });
  const [active, setActive] = useState(0);
  const term = searchTerm(q);

  useEffect(() => {
    const show = () => {
      if (dialog.current?.open) return;
      setQ("");
      setActive(0);
      dialog.current?.showModal();
    };
    const keys = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      // The live browser's keys belong to the site being filled.
      if (e.defaultPrevented || (e.target as Element | null)?.tagName === "CANVAS") return;
      e.preventDefault();
      if (dialog.current?.open) dialog.current.close();
      else show();
    };
    window.addEventListener("keydown", keys);
    window.addEventListener(OPEN, show);
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener(OPEN, show);
    };
  }, []);

  useEffect(() => {
    if (!term) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(term)}`, { signal: abort.signal, cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<SearchHit[]>) : Promise.reject(new Error("failed"))))
        .then((hits) => setFound({ q: term, hits }))
        .catch(() => {
          if (!abort.signal.aborted) setFound({ q: term, hits: null });
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [term]);

  const answered = term !== null && found.q === term;
  const hits = [...matchPages(q), ...(answered ? (found.hits ?? []) : [])];
  const at = Math.min(active, Math.max(0, hits.length - 1));

  const go = (hit: SearchHit) => {
    dialog.current?.close();
    router.push(hit.href);
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = moveActive(at, e.key === "ArrowDown" ? 1 : -1, hits.length);
      setActive(next);
      document.getElementById(`search-hit-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && hits[at]) {
      e.preventDefault();
      go(hits[at]);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-label="Search"
      // A click on the backdrop closes it.
      onClick={(e) => e.target === dialog.current && dialog.current?.close()}
      className="m-auto mt-[10dvh] w-[min(36rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-line-strong bg-card p-0 text-ink shadow-lg backdrop:bg-black/40"
    >
      <div className="flex items-center gap-2 border-b border-line p-2">
        <input
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls="search-hits"
          aria-activedescendant={hits[at] ? `search-hit-${at}` : undefined}
          aria-label="Search pages, applications and jobs"
          placeholder="Company, job or page"
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
          className={`${fieldClass} min-h-11 min-w-0 flex-1 !text-base`}
        />
        <button type="button" onClick={() => dialog.current?.close()} className="min-h-11 shrink-0 px-2 text-sm text-link">Close</button>
      </div>
      <ul id="search-hits" role="listbox" aria-label="Results" className="max-h-[60dvh] overflow-y-auto p-1">
        {hits.map((hit, i) => (
          <li
            key={hit.href + hit.title}
            id={`search-hit-${i}`}
            role="option"
            aria-selected={i === at}
            onClick={() => go(hit)}
            onMouseMove={() => setActive(i)}
            className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-1.5 text-sm aria-selected:bg-inset"
          >
            <span className="min-w-0 break-words">
              {hit.title}
              {hit.detail ? <span className="text-muted"> · {hit.detail}</span> : null}
            </span>
            <span className="shrink-0 text-xs text-faint">{hit.group}</span>
          </li>
        ))}
      </ul>
      <p role="status" className="px-4 pb-3 text-xs text-muted empty:hidden">
        {term && !answered ? "Searching…" : answered && found.hits === null ? "Couldn't search just now." : answered && hits.length === 0 ? "Nothing found." : ""}
      </p>
    </dialog>
  );
}
