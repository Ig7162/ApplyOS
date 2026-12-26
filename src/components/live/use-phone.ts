"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

const QUERY = "(pointer: coarse)";
const subscribe = (changed: () => void) => {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
};

/** A touch screen: it gets the touch layer and the phone controls. False while rendering on the server. */
export const useTouchScreen = (): boolean => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);

/** The part of the window that is really visible: it shrinks and moves when the phone's keyboard is open. */
export function useVisualViewport(active: boolean): { top: number; height: number } | null {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    const read = () => setBox({ top: vv.offsetTop, height: vv.height });
    read();
    vv.addEventListener("resize", read);
    vv.addEventListener("scroll", read);
    return () => {
      vv.removeEventListener("resize", read);
      vv.removeEventListener("scroll", read);
    };
  }, [active]);
  return active ? box : null;
}
