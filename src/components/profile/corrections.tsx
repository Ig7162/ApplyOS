import { deleteCorrectionAction } from "@/app/profile/learned-actions";
import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { db } from "@/db";
import { listCorrections, type SavedCorrection } from "@/db/corrections";
import { REASON_WORDS } from "@/domain/corrections";
import { reportKeyring } from "@/lib/report-keyring";

const effect = (c: SavedCorrection): string =>
  c.effect === "ANSWER" ? `Answer: ${c.values.join(", ")}` : c.effect === "BLANK" ? "Leave it blank" : "Ask me each time";

/** Server component, never rendered in demo mode. `userId` must come from verifySession(). */
export async function Corrections({ userId }: { userId: string }) {
  const corrections = await listCorrections(db, userId, reportKeyring());
  if (corrections.length === 0) return null;
  return (
    <details className="border-t border-line">
      <summary className="tap cursor-pointer px-4 py-3 text-sm font-semibold">Corrections ({corrections.length})</summary>
      <ul className="flex flex-col divide-y divide-line">
        {corrections.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1 basis-48">
              <p className="break-words font-medium">{c.label}</p>
              <p className="whitespace-pre-wrap break-words">{effect(c)}</p>
              <p className="text-xs text-muted">{REASON_WORDS[c.reason]}</p>
            </div>
            <form action={deleteCorrectionAction}>
              <input type="hidden" name="id" value={c.id} />
              <ConfirmButton message="Delete this correction? The question is answered as before." className={buttonClass("danger")}>Delete</ConfirmButton>
            </form>
          </li>
        ))}
      </ul>
    </details>
  );
}
