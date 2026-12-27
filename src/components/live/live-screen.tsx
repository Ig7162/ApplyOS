"use client";

import { useEffect, useRef, type Dispatch, type ReactNode, type RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import type { Pill, ViewEvent, ViewState } from "@/lib/live-view-state";
import { useVisualViewport } from "./use-phone";
import { useStage, type StageGoal } from "./use-stage";

const btn = buttonClass("secondary");

export interface PhoneView {
  title: string;
  connected: boolean;
  goal: StageGoal | null;
  send: (x: number, y: number, mask: number) => void;
  /** Always in sight in the full-screen view (the demo-mode warning). */
  notice?: ReactNode;
  /** The controls under the full-screen picture. */
  dock: ReactNode;
  typing: boolean;
  onOpen: () => void;
}

/**
 * The live picture and its toolbar. The noVNC container stays mounted through zoom and full screen changes, so the
 * connection is never dropped. On a touch screen (`phone`) the inline picture is a preview that opens full screen, where
 * it can be pinched, dragged and tapped (use-stage.ts).
 */
export function LiveScreen({ screenRef, view, dispatch, pill, waiting = null, tools, phone = null, children }: {
  screenRef: RefObject<HTMLDivElement | null>;
  view: ViewState;
  dispatch: Dispatch<ViewEvent>;
  pill: Pill | null;
  /** Shown over the empty picture until it connects. */
  waiting?: { text: string; busy: boolean } | null;
  /** More toolbar buttons. */
  tools?: ReactNode;
  phone?: PhoneView | null;
  /** Below the picture. */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const full = view.screen !== "inline";
  const phoneFull = full && phone !== null;
  const visible = useVisualViewport(phoneFull);
  const { screenStyle, layerRef, handlers } = useStage({ active: phoneFull, connected: phone?.connected ?? false, stageRef, screenRef, goal: phone?.goal ?? null, send: phone?.send ?? (() => undefined) });
  // With the keyboard open on a short screen, every line goes to the picture.
  const cramped = phone?.typing === true && visible !== null && visible.height < 420;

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
    exit.current?.focus({ preventScroll: true });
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

  const badge = <span role="status">{pill ? <Badge variant={pill.variant}>{pill.label}</Badge> : null}</span>;

  return (
    <div
      ref={box}
      {...(phoneFull ? { role: "dialog", "aria-modal": true, "aria-label": "Live view", style: visible ? { top: visible.top, height: visible.height } : { top: 0, height: "100dvh" } } : {})}
      className={
        phoneFull
          ? "fixed inset-x-0 z-[60] flex flex-col overflow-hidden bg-card pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]"
          : full
            ? `flex flex-col gap-2 overflow-y-auto bg-card pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(0.5rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] ${view.screen === "overlay" ? "fixed inset-0 z-50" : ""}`
            : "flex flex-col gap-3"
      }
    >
      {phoneFull ? (
        cramped ? null : (
          <div className="flex shrink-0 items-center gap-2 border-b border-line pt-[env(safe-area-inset-top)] pl-3">
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">{phone.title}</p>
            {badge}
            <button ref={exit} type="button" className="flex h-11 w-11 items-center justify-center text-lg text-muted" aria-label="Close live view" onClick={toggle}>
              <span aria-hidden>✕</span>
            </button>
          </div>
        )
      ) : (
        <div role="toolbar" aria-label="Live view tools" className="flex flex-wrap items-center gap-2">
          {badge}
          <span className="flex-1" />
          {tools}
          {phone ? (
            <button type="button" className={btn} onClick={phone.onOpen}>Open live view</button>
          ) : (
            <>
              <button type="button" className={btn} aria-pressed={view.zoom === "actual"} onClick={() => dispatch({ type: "toggleZoom" })}>
                {view.zoom === "fit" ? "100%" : "Fit"}
              </button>
              <button ref={exit} type="button" className={btn} onClick={toggle}>
                {full ? "Exit full screen" : "Full screen"}
              </button>
            </>
          )}
        </div>
      )}
      {phoneFull ? phone.notice : null}
      {/* The picture's box is noVNC's own: what lies over it never reaches it. */}
      <div ref={stageRef} className={phoneFull ? "relative min-h-0 w-full flex-1 overflow-hidden bg-[#111]" : `relative w-full ${full ? "min-h-[50dvh] flex-1" : "aspect-[16/10]"}`}>
        <div
          ref={screenRef}
          style={screenStyle}
          className={phoneFull ? "absolute left-0 top-0 overflow-hidden" : `absolute inset-0 overflow-hidden bg-[#111] ${full ? "" : "rounded-xl border border-line-strong"}`}
          aria-label="Live browser"
        />
        {phoneFull ? <div ref={layerRef} {...handlers} data-testid="touch-layer" className="absolute inset-0 touch-none select-none [-webkit-touch-callout:none]" /> : null}
        {phone && !full && !waiting ? <button type="button" className="absolute inset-0 rounded-xl" aria-label="Open live view full screen" onClick={phone.onOpen} /> : null}
        {waiting ? (
          <div role="status" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-[#a1a1aa]">
            {waiting.busy ? <span aria-hidden className="h-6 w-6 rounded-full border-2 border-[#3f3f46] border-t-[#a5b4fc] motion-safe:animate-spin" /> : null}
            {waiting.text}
          </div>
        ) : null}
        {cramped ? (
          <button ref={exit} type="button" className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-lg bg-card text-muted" aria-label="Close live view" onClick={toggle}>
            <span aria-hidden>✕</span>
          </button>
        ) : null}
      </div>
      {phoneFull ? (
        <div className={`flex shrink-0 flex-col gap-2 border-t border-line p-2 ${phone.typing ? "" : "pb-[max(0.5rem,env(safe-area-inset-bottom))]"} ${cramped ? "[&_[data-step]]:hidden" : ""}`}>{phone.dock}</div>
      ) : (
        children
      )}
    </div>
  );
}
