/**
 * Answers can draw new questions ("Are you Hispanic/Latino?" answered No brings up the race question). When everything
 * queued is done and something was written since the last look, the form is read once more, at most twice.
 */
export const MAX_REVEALS = 2;

export function revealer<T>(o: {
  /** The fields in page order; new ones are put where they are on the page. */
  fields: T[];
  keyOf: (field: T) => string;
  read: () => Promise<T[]>;
  /** How many answers were written so far. */
  written: () => number;
  settle: () => Promise<void>;
  /** Takes in the new ones (queues them). */
  add: (fresh: T[]) => void;
}): () => Promise<boolean> {
  let rounds = 0;
  let seen = 0;
  return async () => {
    if (rounds >= MAX_REVEALS || o.written() === seen) return false;
    seen = o.written();
    rounds += 1;
    await o.settle();
    const now = await o.read();
    const known = new Set(o.fields.map(o.keyOf));
    const fresh: T[] = [];
    let after = -1;
    for (const field of now) {
      const at = o.fields.findIndex((f) => o.keyOf(f) === o.keyOf(field));
      if (at >= 0) after = at;
      else if (!known.has(o.keyOf(field))) {
        o.fields.splice(++after, 0, field);
        fresh.push(field);
      }
    }
    o.add(fresh);
    return fresh.length > 0;
  };
}
