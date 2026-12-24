import type { ReactNode } from "react";
import { discardPreparedAction, openPreparedAction } from "@/app/review/actions";
import { Button } from "@/components/ui/button";
import { MoreList } from "@/components/ui/more-list";
import { cardClass } from "@/components/ui/card";
import type { PreparedItem } from "@/db/prepared";
import { formatWait } from "@/domain/wait-time";

const muted = "text-sm text-muted";

/** The "Open & finish" button on its own, for the phone action bar on the live page. */
export function OpenPreparedForm({ id }: { id: string }) {
  return (
    <form action={openPreparedAction} className="flex">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="primary" className="w-full">Open &amp; finish</Button>
    </form>
  );
}

export function PreparedActions({ id }: { id: string }) {
  return (
    <div className="flex items-center gap-3">
      <form action={openPreparedAction}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="primary">Open &amp; finish</Button>
      </form>
      <form action={discardPreparedAction}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="ghost">Discard</Button>
      </form>
    </div>
  );
}

function needsLine(item: PreparedItem): string {
  if (item.needs.length > 0) return `Needs: ${item.needs.join(", ")}`;
  if (item.reason === "CAPTCHA") return "Needs: a CAPTCHA solved";
  if (item.reason === "LOGIN_REQUIRED") return "Needs: you to sign in";
  if (item.reason === "WORKDAY_ACCOUNT") return "Needs: a Workday account";
  return "Needs: your review";
}

/** What one prepared application is waiting for. Labels and reasons only. */
export function PreparedDetails({ item, now }: { item: PreparedItem; now: Date }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className={muted}>{needsLine(item)}</span>
      {item.notes.map((note) => (
        <span key={note} className="text-xs text-muted">{note}</span>
      ))}
      <span className="text-xs text-muted">
        Prepared {formatWait(item.preparedAt, now)} ago{item.tailored ? " · tailored resume" : ""}
        {item.saved ? "" : " · will be filled again from your profile"}
      </span>
      {item.postingClosed ? <span className="text-xs font-medium text-danger-ink">Posting closed</span> : null}
      {item.humanTouched ? <span className="text-xs text-muted">If you pressed Submit yourself, check your email first.</span> : null}
    </div>
  );
}

export function PreparedList({ items, now, prompts }: {
  items: readonly PreparedItem[];
  now: Date;
  /** Shown inside a row: the Workday account question. */
  prompts?: ReadonlyMap<string, ReactNode>;
}) {
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Prepared ({items.length})</h2>
      <MoreList
        className={`${cardClass} flex flex-col divide-y divide-line py-1`}
        items={items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="flex min-w-0 flex-col">
              <span className="font-medium">{item.role} at {item.company}</span>
              <PreparedDetails item={item} now={now} />
            </div>
            <PreparedActions id={item.id} />
            {prompts?.get(item.id)}
          </li>
        ))}
      />
    </section>
  );
}
