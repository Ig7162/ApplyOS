/**
 * Batch review: a card leaves the deck as soon as it is dealt with, while the server is still saving. Pure.
 *
 * `id` is the application; `key` is the version of its card that was acted on. While a save is pending every version of
 * that application is hidden; once saved only the version acted on is, so an approved form can come back to be sent.
 */
export interface DeckSaves {
  /** id -> key of the card being saved. */
  pending: ReadonlyMap<string, string>;
  /** Keys saved, until a fresh list no longer holds them. */
  saved: ReadonlySet<string>;
  /** id -> why its last save did not happen. */
  failed: ReadonlyMap<string, SaveFailure>;
}

export interface SaveFailure {
  company: string;
  reason: string;
}

export type SaveEvent =
  | { type: "start"; id: string; key: string }
  | { type: "saved"; id: string }
  | { type: "failed"; id: string; company: string; reason: string }
  | { type: "dismiss"; id: string }
  /** The keys the server lists now. */
  | { type: "listed"; keys: readonly string[] };

export const NO_SAVES: DeckSaves = { pending: new Map(), saved: new Set(), failed: new Map() };

export function isHidden(saves: DeckSaves, id: string, key: string): boolean {
  return saves.pending.has(id) || saves.saved.has(key);
}

const without = <V>(map: ReadonlyMap<string, V>, id: string) => new Map([...map].filter(([k]) => k !== id));

/** Returns the same object when nothing changes: a "start" that returns it must not be sent to the server. */
export function saveReducer(saves: DeckSaves, event: SaveEvent): DeckSaves {
  switch (event.type) {
    case "start":
      if (isHidden(saves, event.id, event.key)) return saves;
      return { ...saves, pending: new Map(saves.pending).set(event.id, event.key), failed: without(saves.failed, event.id) };
    case "saved": {
      const key = saves.pending.get(event.id);
      if (key === undefined) return saves;
      return { ...saves, pending: without(saves.pending, event.id), saved: new Set(saves.saved).add(key) };
    }
    case "failed": {
      if (!saves.pending.has(event.id)) return saves;
      const failure = { company: event.company, reason: event.reason };
      return { ...saves, pending: without(saves.pending, event.id), failed: new Map(saves.failed).set(event.id, failure) };
    }
    case "dismiss":
      return saves.failed.has(event.id) ? { ...saves, failed: without(saves.failed, event.id) } : saves;
    case "listed": {
      const kept = [...saves.saved].filter((key) => event.keys.includes(key));
      return kept.length === saves.saved.size ? saves : { ...saves, saved: new Set(kept) };
    }
  }
}
