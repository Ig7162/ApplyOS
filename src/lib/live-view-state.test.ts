import { describe, expect, it } from "vitest";
import { connectionPill, INITIAL_VIEW, PASTE_MAX, pasteText, typedText, viewReducer, zoomSettings } from "./live-view-state";

describe("viewReducer", () => {
  it("toggles zoom and full screen independently", () => {
    const zoomed = viewReducer(INITIAL_VIEW, { type: "toggleZoom" });
    expect(zoomed).toEqual({ zoom: "actual", screen: "inline" });
    const full = viewReducer(zoomed, { type: "enter", native: false });
    expect(full).toEqual({ zoom: "actual", screen: "overlay" });
    expect(viewReducer(full, { type: "nativeClosed" })).toBe(full);
    expect(viewReducer(full, { type: "exit" }).screen).toBe("inline");
    expect(viewReducer(viewReducer(full, { type: "enter", native: true }), { type: "nativeClosed" }).screen).toBe("inline");
  });

  it("scales when fitting and pans at 100%", () => {
    expect(zoomSettings("fit")).toEqual({ scaleViewport: true, clipViewport: false, dragViewport: false });
    expect(zoomSettings("actual")).toEqual({ scaleViewport: false, clipViewport: true, dragViewport: true });
  });
});

describe("connectionPill", () => {
  const base = { conn: "closed", retrying: false, wasConnected: false, scope: null } as const;
  it("names each state", () => {
    expect(connectionPill({ ...base, conn: "connected", scope: "VIEW" })?.label).toBe("Connected · View only");
    expect(connectionPill({ ...base, conn: "connected", scope: "CONTROL" })?.label).toBe("Connected · Control");
    expect(connectionPill({ ...base, retrying: true, wasConnected: true })?.label).toBe("Reconnecting…");
    expect(connectionPill({ ...base, conn: "connecting" })?.label).toBe("Connecting…");
    expect(connectionPill(base)).toBeNull();
  });
});

describe("pasteText", () => {
  it("never types Enter or Tab, and is capped", () => {
    expect(pasteText(" a\r\nb\tc\n")).toBe("a b c");
    expect(pasteText("x".repeat(PASTE_MAX + 5))).toHaveLength(PASTE_MAX);
  });
});

describe("typedText", () => {
  it("never types Enter or Tab, and keeps the spaces as typed", () => {
    expect(typedText(" a\r\nb\tc ")).toBe(" a b c ");
    expect(typedText("x".repeat(PASTE_MAX + 5))).toHaveLength(PASTE_MAX);
  });
});
