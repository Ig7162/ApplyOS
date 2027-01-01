/** "Undo" for what was just discarded (10 minutes). Server rendered, so it appears as soon as a discard revalidates. */
import { undoDiscardAction } from "@/app/review/actions";
import { Button } from "@/components/ui/button";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { listDiscarded } from "@/db/prepared";
import { UNDO_DISCARD_MINUTES } from "@/domain/bulk";

function Undo({ ids, label }: { ids: readonly string[]; label: string }) {
  return (
    <form action={undoDiscardAction}>
      {ids.map((id) => <input key={id} type="hidden" name="id" value={id} />)}
      <Button type="submit" variant="secondary">{label}</Button>
    </form>
  );
}

/** `only`: just this application (its live page). The session's own user id must be passed. */
export async function DiscardedNotice({ userId, only }: { userId: string; only?: string }) {
  const found = (await listDiscarded(db, userId)).filter((d) => only === undefined || d.id === only);
  if (found.length === 0) return null;
  const [first] = (await loadDemo(db, userId)).mask(found);
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-inset px-4 py-2 text-sm">
      <p>
        {found.length === 1 ? `Discarded ${first!.role} at ${first!.company}.` : `Discarded ${found.length} applications.`}{" "}
        <span className="text-muted">You can undo for {UNDO_DISCARD_MINUTES} minutes.</span>
      </p>
      <Undo ids={found.map((d) => d.id)} label={found.length === 1 ? "Undo" : "Undo all"} />
    </div>
  );
}
