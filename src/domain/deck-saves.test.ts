import { describe, expect, it } from "vitest";
import { isHidden, NO_SAVES, saveReducer, type DeckSaves, type SaveEvent } from "./deck-saves";

const after = (...events: SaveEvent[]): DeckSaves => events.reduce(saveReducer, NO_SAVES);
const start = (id: string, key = `${id}:v1`): SaveEvent => ({ type: "start", id, key });
const failed = (id: string): SaveEvent => ({ type: "failed", id, company: "Acme", reason: "No." });

describe("batch deck saves", () => {
  it("hides a card as soon as its save starts, whatever version a refresh brings", () => {
    const saves = after(start("a"));
    expect(isHidden(saves, "a", "a:v1")).toBe(true);
    expect(isHidden(saves, "a", "a:v2")).toBe(true);
    expect(isHidden(saves, "b", "b:v1")).toBe(false);
  });

  it("never starts the same card twice, pending or saved", () => {
    const pending = after(start("a"));
    expect(saveReducer(pending, start("a"))).toBe(pending);
    const saved = after(start("a"), { type: "saved", id: "a" });
    expect(saveReducer(saved, start("a"))).toBe(saved);
  });

  it("keeps several saves apart", () => {
    const saves = after(start("a"), start("b"), start("c"), { type: "saved", id: "a" }, failed("b"));
    expect(["a", "b", "c"].map((id) => isHidden(saves, id, `${id}:v1`))).toEqual([true, false, true]);
    expect([...saves.failed]).toEqual([["b", { company: "Acme", reason: "No." }]]);
  });

  it("lets a new version of a saved card back", () => {
    const saves = after(start("a"), { type: "saved", id: "a" });
    expect(isHidden(saves, "a", "a:v1")).toBe(true);
    expect(isHidden(saves, "a", "a:v2")).toBe(false);
  });

  it("forgets a saved card once the list no longer holds it, so Undo can bring it back", () => {
    const saved = after(start("a"), { type: "saved", id: "a" });
    expect(saveReducer(saved, { type: "listed", keys: ["a:v1"] })).toBe(saved);
    expect(isHidden(saveReducer(saved, { type: "listed", keys: [] }), "a", "a:v1")).toBe(false);
    const pending = after(start("a"), { type: "listed", keys: [] });
    expect(isHidden(pending, "a", "a:v1")).toBe(true);
  });

  it("brings a failed card back and drops the reason on a retry or a dismiss", () => {
    const back = after(start("a"), failed("a"));
    expect(isHidden(back, "a", "a:v1")).toBe(false);
    expect(saveReducer(back, start("a")).failed.size).toBe(0);
    expect(saveReducer(back, { type: "dismiss", id: "a" }).failed.size).toBe(0);
  });
});
