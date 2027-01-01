import { CopyButton } from "@/components/live/copy-button";
import type { Detail } from "@/domain/my-details";

export function DetailList({ rows }: { rows: readonly Detail[] }) {
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-card">
      {rows.map((r, i) => (
        <li key={`${i}-${r.label}`} className="flex items-center gap-3 px-3 py-2 sm:px-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted">{r.label}</p>
            <p className="break-words text-sm">{r.value}</p>
          </div>
          <span className="shrink-0"><CopyButton text={r.value} label={r.label} /></span>
        </li>
      ))}
    </ul>
  );
}
