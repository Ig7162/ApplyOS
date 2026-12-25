"use client";

import { useEffect, useRef, type Dispatch, type ReactNode, type RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import type { Pill, ViewEvent, ViewState } from "@/lib/live-view-state";

const btn = buttonClass("secondary");

/**
 * The live picture and its toolbar. The noVNC container stays mounted through zoom and full screen changes, so the
 * connection is never dropped.
 */
export function LiveScreen({ screenRef, view, dispatch, pill, waiting = null, tools, children }: {
  screenRef: RefObject<HTMLDivElement | null>;
  view: ViewState;
  dispatch: Dispatch<ViewEvent>;
  pill: Pill | null;
  /** Shown over the empty picture until it connects. */
  waiting?: { text: string; busy: boolean } | null;
  /** More toolbar buttons. */
  tools?: ReactNode;
  /** Below the picture (the phone keyboard). */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const full = view.screen !== "inline";

  useEffect(() => {
    const changed = () => {
      if (!document.fullscreenElement) dispatch({ type: "nativeClosed" });
    };
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, [dispatch]);

  // The overlay keeps the page behind it still. Escape is left alone: in control it belongs to the remote browser.
  useEffect(() => {
    if (view.screen !== "overlay") return;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    exit.current?.focus();
    return () => {
      document.body.style.overflow = before;
    };
  }, [view.screen]);

  async function toggle() {
    if (full) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
      dispatch({ type: "exit" });
      return;
    }
    const el = box.current;
    if (el && document.fullscreenEnabled && el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return dispatch({ type: "enter", native: true });
      } catch {
        // Refused: use the overlay.
      }
    }
    dispatch({ type: "enter", native: false });
  }

  return (
    <div
      ref={box}
      className={
        full
          ? `flex flex-col gap-2 overflow-y-auto bg-card pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(0.5rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] ${view.screen === "overlay" ? "fixed inset-0 z-50" : ""}`
          : "flex flex-col gap-3"
      }
    >
      <div role="toolbar" aria-label="Live view tools" className="flex flex-wrap items-center gap-2">
        <span role="status">{pill ? <Badge variant={pill.variant}>{pill.label}</Badge> : null}</span>
        <span className="flex-1" />
        {tools}
        <button type="button" className={btn} aria-pressed={view.zoom === "actual"} onClick={() => dispatch({ type: "toggleZoom" })}>
          {view.zoom === "fit" ? "100%" : "Fit"}
        </button>
        <button ref={exit} type="button" className={btn} onClick={toggle}>
          {full ? "Exit full screen" : "Full screen"}
        </button>
      </div>
      {/* The picture's box is noVNC's own: the waiting note lies over it and never takes clicks. */}
      <div className={`relative w-full ${full ? "min-h-[50dvh] flex-1" : "aspect-[16/10]"}`}>
        <div
          ref={screenRef}
          className={`absolute inset-0 overflow-hidden bg-[#111] ${full ? "" : "rounded-xl border border-line-strong"}`}
          aria-label="Live browser"
        />
        {waiting ? (
          <div role="status" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-[#a1a1aa]">
            {waiting.busy ? <span aria-hidden className="h-6 w-6 rounded-full border-2 border-[#3f3f46] border-t-[#a5b4fc] motion-safe:animate-spin" /> : null}
            {waiting.text}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}
