"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";
import {
  fitScreen,
  fitWidth,
  focusView,
  gesture,
  IDLE_GESTURE,
  REMOTE_SIZE,
  resizeView,
  sendTap,
  sendWheel,
  type GestureEvent,
  type Point,
  type Rect,
  type Size,
  type View,
} from "@/lib/live-gestures";

/** Where the picture should go. A new `seq` applies it, and it holds through resizes until a finger moves it. */
export interface StageGoal {
  seq: number;
  to: "width" | "screen" | Rect;
}

const viewFor = (to: StageGoal["to"], stage: Size, remote: Size): View =>
  to === "width" ? fitWidth(stage, remote) : to === "screen" ? fitScreen(stage, remote) : focusView(to, stage, remote);

/**
 * The zoomed, pannable picture of the full-screen phone view. All touches land on a layer above noVNC, which never sees
 * them: what reaches the remote browser is only the clicks and wheel steps sent from here.
 */
export function useStage({ active, connected, stageRef, screenRef, goal, send }: {
  active: boolean;
  connected: boolean;
  stageRef: RefObject<HTMLDivElement | null>;
  screenRef: RefObject<HTMLDivElement | null>;
  goal: StageGoal | null;
  /** RFB pointer message at a remote pixel. */
  send: (x: number, y: number, mask: number) => void;
}) {
  const [shown, setShown] = useState<{ view: View; remote: Size } | null>(null);
  const view = useRef<View | null>(null);
  const size = useRef<Size>({ w: 0, h: 0 });
  const remote = useRef<Size>(REMOTE_SIZE);
  const held = useRef<StageGoal["to"] | null>("width");
  const applied = useRef(-1);
  const state = useRef(IDLE_GESTURE);
  const tapped = useRef<Point | undefined>(undefined);
  const layerRef = useRef<HTMLDivElement>(null);

  const show = (next: View) => {
    view.current = next;
    setShown({ view: next, remote: remote.current });
  };

  const readRemote = () => {
    const canvas = screenRef.current?.querySelector("canvas");
    if (canvas && canvas.width > 0 && canvas.height > 0) remote.current = { w: canvas.width, h: canvas.height };
  };

  useEffect(() => {
    const box = stageRef.current;
    if (!active || !box) return;
    const measure = () => {
      const next = { w: box.clientWidth, h: box.clientHeight };
      if (next.w === 0 || next.h === 0) return;
      const before = size.current;
      size.current = next;
      readRemote();
      if (held.current !== null || !view.current) show(viewFor(held.current ?? "width", next, remote.current));
      else show(resizeView(view.current, before, next, remote.current, tapped.current));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => {
      watch.disconnect();
      // Leaving: the next opening starts afresh.
      view.current = null;
      held.current = "width";
      tapped.current = undefined;
      state.current = IDLE_GESTURE;
      setShown(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only read refs
  }, [active, stageRef]);

  // The connection says how big the remote screen is.
  useEffect(() => {
    if (!active || !connected || size.current.w === 0) return;
    readRemote();
    show(held.current !== null || !view.current ? viewFor(held.current ?? "width", size.current, remote.current) : view.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only read refs
  }, [active, connected]);

  useEffect(() => {
    if (!active || !goal || goal.seq === applied.current || size.current.w === 0) return;
    applied.current = goal.seq;
    held.current = goal.to;
    tapped.current = undefined;
    readRemote();
    show(viewFor(goal.to, size.current, remote.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only read refs
  }, [active, goal]);

  // Safari would zoom or bounce the page under these; React cannot register them as non-passive.
  useEffect(() => {
    const layer = layerRef.current;
    if (!active || !layer) return;
    const stop = (e: Event) => e.preventDefault();
    const names = ["touchstart", "touchmove", "touchend", "gesturestart", "gesturechange", "contextmenu"];
    for (const name of names) layer.addEventListener(name, stop, { passive: false });
    return () => {
      for (const name of names) layer.removeEventListener(name, stop);
    };
  }, [active]);

  function feed(type: GestureEvent["type"], e: PointerEvent<HTMLDivElement>) {
    if (!view.current) return;
    // Keeps the focus where it is, so the phone's keyboard stays open.
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    if (type === "down") {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // The pointer is already gone.
      }
    }
    const out = gesture(state.current, view.current, { type, id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top, at: e.timeStamp }, size.current, remote.current);
    state.current = out.state;
    if (out.view !== view.current) {
      if (out.view.x !== view.current.x || out.view.y !== view.current.y || out.view.scale !== view.current.scale) held.current = null;
      show(out.view);
    }
    if (out.tap) {
      tapped.current = out.tap;
      held.current = null;
      sendTap(send, out.tap);
    }
    if (out.scroll) sendWheel(send, out.scroll);
  }

  const screenStyle: CSSProperties | undefined =
    active && shown
      ? { width: shown.remote.w, height: shown.remote.h, transform: `translate(${shown.view.x}px, ${shown.view.y}px) scale(${shown.view.scale})`, transformOrigin: "0 0" }
      : undefined;

  return {
    screenStyle,
    layerRef,
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => feed("down", e),
      onPointerMove: (e: PointerEvent<HTMLDivElement>) => feed("move", e),
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => feed("up", e),
      onPointerCancel: (e: PointerEvent<HTMLDivElement>) => feed("cancel", e),
    },
  };
}
