/**
 * Pure math of the phone live view: where the remote screen sits in the stage, and what touches do to it. Stage points
 * are CSS pixels from the stage's top-left corner; remote points are framebuffer pixels. DPR never enters into it.
 */
export interface Size {
  w: number;
  h: number;
}
export interface Point {
  x: number;
  y: number;
}
/** A remote point p is drawn at p * scale + (x, y). */
export interface View {
  scale: number;
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The runner's screen (docker/browser-runner/entrypoint.sh), until the connection says otherwise. */
export const REMOTE_SIZE: Size = { w: 1280, h: 800 };

/** A finger that moved less than this is still a tap. */
export const TAP_SLOP = 10;
/** Held longer than this, a touch is not a tap: a long press does nothing. */
export const TAP_MS = 500;
/** Remote pixels of dragging past the edge for one wheel step. */
export const WHEEL_STEP = 90;
const MAX_TICKS = 6;
const ZOOM_RANGE = 4;

/** The whole remote screen in the stage. */
export const containScale = (stage: Size, remote: Size): number => Math.min(stage.w / remote.w, stage.h / remote.h) || 1;
export const scaleLimits = (stage: Size, remote: Size) => {
  const min = containScale(stage, remote);
  return { min, max: Math.max(min * ZOOM_RANGE, 1.5) };
};
const clampNumber = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Keeps the zoom in range and the picture over the stage; a side that fits is centred. */
export function clampView(view: View, stage: Size, remote: Size): View {
  const { min, max } = scaleLimits(stage, remote);
  const scale = clampNumber(view.scale, min, max);
  const axis = (at: number, room: number, length: number) => (length <= room ? (room - length) / 2 : clampNumber(at, room - length, 0));
  return { scale, x: axis(view.x, stage.w, remote.w * scale), y: axis(view.y, stage.h, remote.h * scale) };
}

export const fitScreen = (stage: Size, remote: Size): View => clampView({ scale: containScale(stage, remote), x: 0, y: 0 }, stage, remote);
/** As wide as the stage, from the top. */
export const fitWidth = (stage: Size, remote: Size): View => clampView({ scale: stage.w / remote.w, x: 0, y: 0 }, stage, remote);

export const toRemote = (view: View, p: Point): Point => ({ x: (p.x - view.x) / view.scale, y: (p.y - view.y) / view.scale });
export const toStage = (view: View, p: Point): Point => ({ x: p.x * view.scale + view.x, y: p.y * view.scale + view.y });
export const insideRemote = (p: Point, remote: Size): boolean => p.x >= 0 && p.y >= 0 && p.x < remote.w && p.y < remote.h;

/** Zoomed so a field is readable and centred. One too wide for that shows from its left edge, where typing starts. */
export function focusView(rect: Rect, stage: Size, remote: Size): View {
  const { max } = scaleLimits(stage, remote);
  const margin = 12;
  const scale = clampNumber((stage.w - 2 * margin) / Math.max(rect.width, 1), Math.min(0.75, max), Math.min(1, max));
  const wide = rect.width * scale > stage.w - 2 * margin;
  const x = wide ? margin - rect.x * scale : stage.w / 2 - (rect.x + rect.width / 2) * scale;
  return clampView({ scale, x, y: stage.h / 2 - (rect.y + rect.height / 2) * scale }, stage, remote);
}

/** After the stage changed size (rotation, keyboard): the same zoom, with `anchor` (else the middle) still on screen. */
export function resizeView(view: View, before: Size, after: Size, remote: Size, anchor?: Point): View {
  const middle = toRemote(view, { x: before.w / 2, y: before.h / 2 });
  const shown = anchor ? toStage(view, anchor) : null;
  const inside = shown && shown.x >= 0 && shown.y >= 0 && shown.x <= after.w && shown.y <= after.h;
  if (inside) return clampView(view, after, remote);
  const centre = anchor ?? middle;
  const scale = clampNumber(view.scale, scaleLimits(after, remote).min, scaleLimits(after, remote).max);
  return clampView({ scale, x: after.w / 2 - centre.x * scale, y: after.h / 2 - centre.y * scale }, after, remote);
}

export interface Pointer extends Point {
  id: number;
}
export interface GestureState {
  pointers: Pointer[];
  /** press = may still become a tap; spent = nothing more happens until every finger is up. */
  mode: "idle" | "press" | "pan" | "pinch" | "spent";
  start: Point & { at: number };
  /** The direction of a one-finger drag, fixed when it starts: only it can scroll the remote page. */
  axis: "x" | "y" | null;
  /** Drag past the edge not yet worth a wheel step, in remote pixels. */
  carry: number;
}
export const IDLE_GESTURE: GestureState = { pointers: [], mode: "idle", start: { x: 0, y: 0, at: 0 }, axis: null, carry: 0 };

export interface GestureEvent extends Pointer {
  type: "down" | "move" | "up" | "cancel";
  at: number;
}
export type WheelDirection = "up" | "down" | "left" | "right";
export interface GestureResult {
  state: GestureState;
  view: View;
  /** A click, in remote pixels. */
  tap?: Point;
  /** Wheel steps for the remote page, at the remote point under the finger. */
  scroll?: Point & { direction: WheelDirection; ticks: number };
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const whole = (p: Point, remote: Size): Point => ({
  x: clampNumber(Math.floor(p.x), 0, remote.w - 1),
  y: clampNumber(Math.floor(p.y), 0, remote.h - 1),
});

/**
 * One finger drags the picture; once the picture cannot move further that way, the same drag scrolls the remote page.
 * Two fingers zoom and move the picture, never scroll or click. A short touch that stayed put is a click.
 */
export function gesture(state: GestureState, view: View, event: GestureEvent, stage: Size, remote: Size): GestureResult {
  const point: Pointer = { id: event.id, x: event.x, y: event.y };
  const known = state.pointers.find((p) => p.id === event.id);

  if (event.type === "down") {
    if (known || state.pointers.length >= 2) return { state: state.mode === "press" ? { ...state, mode: "spent" } : state, view };
    const pointers = [...state.pointers, point];
    if (pointers.length === 2) return { state: { ...state, pointers, mode: "pinch", axis: null, carry: 0 }, view };
    return { state: { pointers, mode: "press", start: { x: event.x, y: event.y, at: event.at }, axis: null, carry: 0 }, view };
  }
  if (!known) return { state, view };

  if (event.type === "up" || event.type === "cancel") {
    const pointers = state.pointers.filter((p) => p.id !== event.id);
    const tapped = event.type === "up" && state.mode === "press" && event.at - state.start.at < TAP_MS && distance(event, state.start) <= TAP_SLOP;
    // A finger left over from a pinch can still drag, but never clicks.
    const next: GestureState = pointers.length === 0 ? IDLE_GESTURE : { ...state, pointers, mode: "pan", axis: null, carry: 0 };
    const at = toRemote(view, state.start);
    return { state: next, view, ...(tapped && insideRemote(at, remote) ? { tap: whole(at, remote) } : {}) };
  }

  const pointers = state.pointers.map((p) => (p.id === event.id ? point : p));
  if (state.mode === "pinch") {
    const [a, b] = state.pointers as [Pointer, Pointer];
    const [c, d] = pointers as [Pointer, Pointer];
    const from = midpoint(a, b);
    const to = midpoint(c, d);
    const held = toRemote(view, from);
    const { min, max } = scaleLimits(stage, remote);
    const scale = clampNumber(view.scale * (distance(c, d) / Math.max(distance(a, b), 1)), min, max);
    return { state: { ...state, pointers }, view: clampView({ scale, x: to.x - held.x * scale, y: to.y - held.y * scale }, stage, remote) };
  }
  if (state.mode === "spent") return { state: { ...state, pointers }, view };
  if (state.mode === "press" && distance(point, state.start) <= TAP_SLOP) {
    // Held still so far; the first position is kept so no movement is lost when the drag starts.
    return { state, view };
  }

  const dx = point.x - known.x;
  const dy = point.y - known.y;
  const axis = state.axis ?? (Math.abs(point.x - state.start.x) > Math.abs(point.y - state.start.y) ? "x" : "y");
  const moved = clampView({ scale: view.scale, x: view.x + dx, y: view.y + dy }, stage, remote);
  // What the picture could not take, along the drag's direction.
  const over = axis === "x" ? dx - (moved.x - view.x) : dy - (moved.y - view.y);
  const carry = Math.abs(over) < 0.001 ? 0 : state.carry + over / view.scale;
  const ticks = Math.min(MAX_TICKS, Math.floor(Math.abs(carry) / WHEEL_STEP));
  const next: GestureState = { ...state, pointers, mode: "pan", axis, carry: ticks > 0 ? Math.sign(carry) * (Math.abs(carry) % WHEEL_STEP) : carry };
  if (ticks === 0) return { state: next, view: moved };
  // The page follows the finger: dragging up reads further down.
  const direction: WheelDirection = axis === "y" ? (carry < 0 ? "down" : "up") : carry < 0 ? "right" : "left";
  return { state: next, view: moved, scroll: { ...whole(toRemote(moved, point), remote), direction, ticks } };
}

/** RFB pointer button masks. */
const WHEEL_MASK: Readonly<Record<WheelDirection, number>> = { up: 8, down: 16, left: 32, right: 64 };

type SendPointer = (x: number, y: number, mask: number) => void;
/** Move there, press, release. */
export function sendTap(send: SendPointer, at: Point): void {
  send(at.x, at.y, 0);
  send(at.x, at.y, 1);
  send(at.x, at.y, 0);
}
export function sendWheel(send: SendPointer, scroll: NonNullable<GestureResult["scroll"]>): void {
  for (let i = 0; i < scroll.ticks; i += 1) {
    send(scroll.x, scroll.y, WHEEL_MASK[scroll.direction]);
    send(scroll.x, scroll.y, 0);
  }
}
