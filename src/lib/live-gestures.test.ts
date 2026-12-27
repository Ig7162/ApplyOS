import { describe, expect, it } from "vitest";
import {
  clampView,
  containScale,
  fitScreen,
  fitWidth,
  focusView,
  gesture,
  IDLE_GESTURE,
  REMOTE_SIZE,
  resizeView,
  scaleLimits,
  sendTap,
  sendWheel,
  TAP_MS,
  toRemote,
  toStage,
  WHEEL_STEP,
  type GestureEvent,
  type GestureResult,
  type Size,
  type View,
} from "./live-gestures";

const PORTRAIT: Size = { w: 390, h: 700 };
const LANDSCAPE: Size = { w: 844, h: 280 };

type Step = [GestureEvent["type"], number, number, number?, number?];
/** Runs [type, x, y, id, time] steps; returns the last result and every tap and scroll along the way. */
function play(view: View, stage: Size, steps: Step[]) {
  let state = IDLE_GESTURE;
  let current = view;
  const taps: NonNullable<GestureResult["tap"]>[] = [];
  const scrolls: NonNullable<GestureResult["scroll"]>[] = [];
  for (const [type, x, y, id = 1, at = 0] of steps) {
    const out = gesture(state, current, { type, x, y, id, at }, stage, REMOTE_SIZE);
    state = out.state;
    current = out.view;
    if (out.tap) taps.push(out.tap);
    if (out.scroll) scrolls.push(out.scroll);
  }
  return { view: current, state, taps, scrolls };
}
const drag = (x: number, y: number, dx: number, dy: number): Step[] => [
  ["down", x, y],
  ...Array.from({ length: 10 }, (_, i): Step => ["move", x + (dx * (i + 1)) / 10, y + (dy * (i + 1)) / 10]),
  ["up", x + dx, y + dy],
];

describe("fitting the remote screen", () => {
  it("fits the whole screen, centred, or its width from the top", () => {
    expect(containScale(PORTRAIT, REMOTE_SIZE)).toBeCloseTo(390 / 1280);
    expect(fitScreen(PORTRAIT, REMOTE_SIZE)).toMatchObject({ x: 0, y: (700 - 800 * (390 / 1280)) / 2 });
    const wide = fitWidth(LANDSCAPE, REMOTE_SIZE);
    expect(wide.scale).toBeCloseTo(844 / 1280);
    expect(wide.y).toBe(0);
  });

  it("zooms from the whole screen to four times that, and at least 1.5", () => {
    expect(scaleLimits(PORTRAIT, REMOTE_SIZE).max).toBe(1.5);
    expect(scaleLimits({ w: 1024, h: 1000 }, REMOTE_SIZE).max).toBeCloseTo(3.2);
    expect(clampView({ scale: 99, x: 0, y: 0 }, PORTRAIT, REMOTE_SIZE).scale).toBe(1.5);
    expect(clampView({ scale: 0, x: 0, y: 0 }, PORTRAIT, REMOTE_SIZE).scale).toBeCloseTo(390 / 1280);
  });

  it("never pans off the picture", () => {
    expect(clampView({ scale: 1, x: 500, y: 500 }, PORTRAIT, REMOTE_SIZE)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(clampView({ scale: 1, x: -5000, y: -5000 }, PORTRAIT, REMOTE_SIZE)).toEqual({ scale: 1, x: 390 - 1280, y: 700 - 800 });
  });

  it.each([0.31, 0.75, 1, 1.5])("maps points there and back at %s", (scale) => {
    const view = { scale, x: -37.5, y: 12 };
    const p = toRemote(view, toStage(view, { x: 511, y: 263 }));
    expect(p.x).toBeCloseTo(511);
    expect(p.y).toBeCloseTo(263);
  });
});

describe("focusing a field", () => {
  const centre = { x: 510, y: 440 };
  it("centres a field at a readable size", () => {
    const view = focusView({ x: 300, y: 420, width: 420, height: 40 }, { w: 390, h: 400 }, REMOTE_SIZE);
    expect(view.scale).toBeCloseTo((390 - 24) / 420);
    expect(toStage(view, centre).x).toBeCloseTo(195);
    expect(toStage(view, centre).y).toBeCloseTo(200);
  });
  it("shows a very wide field from its left edge, never smaller than readable", () => {
    const view = focusView({ x: 300, y: 420, width: 700, height: 40 }, PORTRAIT, REMOTE_SIZE);
    expect(view.scale).toBe(0.75);
    expect(toStage(view, { x: 300, y: 420 }).x).toBeCloseTo(12);
  });
  it("does not blow a small box up past life size", () => {
    expect(focusView({ x: 0, y: 0, width: 30, height: 30 }, PORTRAIT, REMOTE_SIZE)).toMatchObject({ scale: 1, x: 0, y: 0 });
  });
});

describe("resizing", () => {
  it("keeps the tapped point on screen when the keyboard opens or the phone turns", () => {
    const view = { scale: 1, x: -300, y: -50 };
    const anchor = { x: 500, y: 600 };
    const after = { w: 390, h: 300 };
    const shown = toStage(resizeView(view, PORTRAIT, after, REMOTE_SIZE, anchor), anchor);
    expect(shown.x).toBeGreaterThanOrEqual(0);
    expect(shown.y).toBeGreaterThanOrEqual(0);
    expect(shown.x).toBeLessThanOrEqual(after.w);
    expect(shown.y).toBeLessThanOrEqual(after.h);
    const turned = resizeView(view, PORTRAIT, LANDSCAPE, REMOTE_SIZE);
    expect(turned.scale).toBe(1);
  });
});

describe("touches", () => {
  const zoomed = { scale: 1, x: -200, y: -50 };

  it.each([
    [{ scale: 1, x: -200, y: -50 }, PORTRAIT],
    [{ scale: 0.75, x: -100, y: 0 }, LANDSCAPE],
    [fitScreen(PORTRAIT, REMOTE_SIZE), PORTRAIT],
  ])("taps the exact remote pixel at %o", (view, stage) => {
    const at = toStage(view, { x: 640.5, y: 300.5 });
    const { taps } = play(view, stage, [["down", at.x, at.y], ["up", at.x, at.y]]);
    expect(taps).toEqual([{ x: 640, y: 300 }]);
  });

  it("ignores a tap beside the picture", () => {
    expect(play(fitScreen(PORTRAIT, REMOTE_SIZE), PORTRAIT, [["down", 100, 10], ["up", 100, 10]]).taps).toEqual([]);
  });

  it("forgives a small wobble, but not a drag", () => {
    expect(play(zoomed, PORTRAIT, [["down", 100, 100], ["move", 105, 104], ["up", 105, 104]]).taps).toHaveLength(1);
    const dragged = play(zoomed, PORTRAIT, drag(100, 100, 40, 30));
    expect(dragged.taps).toEqual([]);
    expect(dragged.view).toEqual({ scale: 1, x: -160, y: -20 });
  });

  it("does nothing for a long press or a cancelled touch", () => {
    expect(play(zoomed, PORTRAIT, [["down", 100, 100, 1, 0], ["up", 100, 100, 1, TAP_MS]]).taps).toEqual([]);
    expect(play(zoomed, PORTRAIT, [["down", 100, 100], ["cancel", 100, 100]]).taps).toEqual([]);
  });

  it("never clicks once a second finger has been down, whichever lifts first", () => {
    for (const order of [[1, 2], [2, 1]]) {
      const out = play(zoomed, PORTRAIT, [["down", 100, 100, 1], ["down", 200, 100, 2], ["up", 100, 100, order[0]], ["up", 200, 100, order[1]]]);
      expect(out.taps).toEqual([]);
      expect(out.state).toEqual(IDLE_GESTURE);
    }
  });

  it("pinches about the fingers, without scrolling or clicking", () => {
    const held = toRemote(zoomed, { x: 150, y: 100 });
    const out = play(zoomed, PORTRAIT, [["down", 100, 100, 1], ["down", 200, 100, 2], ["move", 75, 100, 1], ["move", 225, 100, 2]]);
    expect(out.view.scale).toBeCloseTo(1.5);
    expect(toStage(out.view, held).x).toBeCloseTo(150);
    expect(toStage(out.view, held).y).toBeCloseTo(100);
    expect(out.scrolls).toEqual([]);
  });

  it("lets the finger left after a pinch drag on", () => {
    const out = play(zoomed, PORTRAIT, [["down", 100, 100, 1], ["down", 200, 100, 2], ["up", 200, 100, 2], ["move", 130, 100, 1], ["up", 130, 100, 1]]);
    expect(out.view.x).toBe(-170);
    expect(out.taps).toEqual([]);
  });

  it("pans first and scrolls the page only with what is left past the edge", () => {
    // 50px of room downwards, then the rest of the drag.
    const out = play({ scale: 1, x: -200, y: -50 }, PORTRAIT, drag(200, 500, 0, -(50 + 2 * WHEEL_STEP)));
    expect(out.view.y).toBe(-100);
    expect(out.scrolls.map((s) => s.direction)).toEqual(["down", "down"].slice(0, out.scrolls.length));
    expect(out.scrolls.reduce((n, s) => n + s.ticks, 0)).toBe(Math.floor((2 * WHEEL_STEP) / WHEEL_STEP));
    expect(out.taps).toEqual([]);
  });

  it("scrolls in all four directions from a fitted picture, at the point under the finger", () => {
    const view = fitScreen(PORTRAIT, REMOTE_SIZE);
    const step = 2 * WHEEL_STEP * view.scale;
    const directions = ([[0, -step], [0, step], [-step, 0], [step, 0]] as const).map(([dx, dy]) => play(view, PORTRAIT, drag(195, 350, dx, dy)).scrolls[0]!);
    expect(directions.map((s) => s.direction)).toEqual(["down", "up", "right", "left"]);
    expect(directions[0]!.x).toBeCloseTo(640, -1);
  });

  it("does not scroll sideways from the wobble of a vertical drag", () => {
    const out = play(fitScreen(PORTRAIT, REMOTE_SIZE), PORTRAIT, drag(195, 500, 60, -200));
    expect(new Set(out.scrolls.map((s) => s.direction))).toEqual(new Set(["down"]));
  });
});

describe("pointer messages", () => {
  it("click as move, press, release; wheel as press and release per step", () => {
    const sent: number[][] = [];
    const send = (x: number, y: number, mask: number) => void sent.push([x, y, mask]);
    sendTap(send, { x: 5, y: 6 });
    sendWheel(send, { x: 1, y: 2, direction: "down", ticks: 2 });
    expect(sent).toEqual([[5, 6, 0], [5, 6, 1], [5, 6, 0], [1, 2, 16], [1, 2, 0], [1, 2, 16], [1, 2, 0]]);
  });
});
