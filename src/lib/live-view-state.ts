/** Pure state of the live viewer's picture: zoom, full screen, the status pill and what a paste may type. */
import type { LiveConn } from "./live-reconnect";

export type Zoom = "fit" | "actual";
/** "native" = the Fullscreen API; "overlay" = a fixed full-viewport box, where the API is missing (iPhone). */
export type Screen = "inline" | "native" | "overlay";

export interface ViewState {
  zoom: Zoom;
  screen: Screen;
}

export type ViewEvent =
  | { type: "toggleZoom" }
  | { type: "enter"; native: boolean }
  | { type: "exit" }
  /** The browser left full screen by itself (Escape, swipe). */
  | { type: "nativeClosed" };

export const INITIAL_VIEW: ViewState = { zoom: "fit", screen: "inline" };

export function viewReducer(state: ViewState, event: ViewEvent): ViewState {
  switch (event.type) {
    case "toggleZoom":
      return { ...state, zoom: state.zoom === "fit" ? "actual" : "fit" };
    case "enter":
      return { ...state, screen: event.native ? "native" : "overlay" };
    case "exit":
      return { ...state, screen: "inline" };
    case "nativeClosed":
      return state.screen === "native" ? { ...state, screen: "inline" } : state;
  }
}

/** The noVNC settings of a zoom level. At 100% the picture is clipped and dragging pans it. */
export const zoomSettings = (zoom: Zoom) => ({ scaleViewport: zoom === "fit", clipViewport: zoom === "actual", dragViewport: zoom === "actual" });

export interface Pill {
  label: string;
  variant: "active" | "needs-you" | "prepared";
}

export function connectionPill(input: { conn: LiveConn; retrying: boolean; wasConnected: boolean; scope: "VIEW" | "CONTROL" | null }): Pill | null {
  if (input.conn === "connected") {
    return input.scope === "CONTROL" ? { label: "Connected · Control", variant: "active" } : { label: "Connected · View only", variant: "prepared" };
  }
  if (input.retrying && input.wasConnected) return { label: "Reconnecting…", variant: "needs-you" };
  if (input.retrying || input.conn === "connecting") return { label: "Connecting…", variant: "prepared" };
  return null;
}

export const PASTE_MAX = 2000;

/**
 * Pasted text as it will be typed. Line breaks and tabs become spaces: typed as keys, Enter could submit the form and
 * Tab would move to another field.
 */
export const pasteText = (raw: string): string => raw.replace(/[\r\n\t]+/g, " ").trim().slice(0, PASTE_MAX);

/** What the phone's typing bar sends: as typed, except that line breaks and tabs become spaces (see pasteText). */
export const typedText = (raw: string): string => raw.replace(/[\r\n\t]+/g, " ").slice(0, PASTE_MAX);
