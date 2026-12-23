import { discardPreparedAction, openPreparedAction } from "@/app/review/actions";
import type { PreparedItem } from "@/db/prepared";
import { formatWait } from "@/domain/wait-time";

const muted = "text-sm text-zinc-600 dark:text-zinc-400";

/** The "Open & finish" button on its own, for the phone action bar on the live page. */
export function OpenPreparedForm({ id }: { id: string }) {
  return (
    <form action={openPreparedAction} className="flex">
      <input type="hidden" name="id" value={id} />
      <button type="submit" className="w-full rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white dark:bg-zinc-50 dark:text-black">
        Open &amp; finish
      </button>
    </form>
  );
}

export function PreparedActions({ id }: { id: string }) {
  return (
    <div className="flex items-center gap-3">
      <form action={openPreparedAction}>
        <input type="hidden" name="id" value={id} />
        <button type="submit" className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white dark:bg-zinc-50 dark:text-black">
          Open &amp; finish
        </button>
      </form>
      <form action={discardPreparedAction}>
        <input type="hidden" name="id" value={id} />
        <button type="submit" className="tap text-sm underline">Discard</button>
      </form>
    </div>
  );
}

function needsLine(item: PreparedItem): string {
  if (item.needs.length > 0) return `Needs: ${item.needs.join(", ")}`;
  if (item.reason === "CAPTCHA") return "Needs: a CAPTCHA solved";
  if (item.reason === "LOGIN_REQUIRED") return "Needs: you to sign in";
  return "Needs: your review";
}

/** What one prepared application is waiting for. Labels and reasons only. */
export function PreparedDetails({ item, now }: { item: PreparedItem; now: Date }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className={muted}>{needsLine(item)}</span>
      {item.notes.map((note) => (
        <span key={note} className="text-xs text-zinc-500">{note}</span>
      ))}
      <span className="text-xs text-zinc-500">
        Prepared {formatWait(item.preparedAt, now)} ago{item.tailored ? " · tailored resume" : ""}
        {item.saved ? "" : " · will be filled again from your profile"}
      </span>
      {item.postingClosed ? <span className="text-xs font-medium text-red-600">Posting closed</span> : null}
      {item.humanTouched ? <span className="text-xs text-zinc-500">If you pressed Submit yourself, check your email first.</span> : null}
    </div>
  );
}

export function PreparedList({ items, now }: { items: readonly PreparedItem[]; now: Date }) {
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-medium">Prepared ({items.length})</h2>
      <ul className="flex flex-col divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex min-w-0 flex-col">
              <span className="font-medium">{item.role} at {item.company}</span>
              <PreparedDetails item={item} now={now} />
            </div>
            <PreparedActions id={item.id} />
          </li>
        ))}
      </ul>
    </section>
  );
}
