import { shortDay, type Week } from "@/domain/insights";

const SERIES = [
  { key: "started", label: "Started", fill: "bg-chart-started" },
  { key: "submitted", label: "Submitted", fill: "bg-chart-submitted" },
] as const;

/** Grouped bars on one axis, with a tooltip on hover or focus and the same numbers as a table. */
export function WeeklyChart({ weeks }: { weeks: readonly Week[] }) {
  const max = Math.max(1, ...weeks.flatMap((w) => [w.started, w.submitted]));
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex gap-4 text-xs text-muted">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className={`h-2.5 w-2.5 rounded-sm ${s.fill}`} />
            {s.label}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <div aria-hidden className="flex h-40 flex-col justify-between text-right text-xs text-muted">
          <span>{max}</span>
          <span>0</span>
        </div>
        <ol className="flex h-40 min-w-0 flex-1 items-end border-b border-line-strong">
          {weeks.map((w, i) => (
            <li
              key={w.weekStart}
              tabIndex={0}
              aria-label={`Week of ${shortDay(w.weekStart)}: ${w.started} started, ${w.submitted} submitted`}
              className="group relative flex h-full flex-1 items-end justify-center gap-0.5 rounded-t hover:bg-soft"
            >
              {SERIES.map((s) => (
                <span key={s.key} aria-hidden className={`w-2.5 max-w-[40%] rounded-t ${s.fill}`} style={{ height: `${(w[s.key] / max) * 100}%` }} />
              ))}
              <span
                aria-hidden
                className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded-lg border border-line bg-card px-2 py-1 text-xs shadow group-hover:block group-focus:block ${i < weeks.length / 2 ? "left-0" : "right-0"}`}
              >
                {shortDay(w.weekStart)}: {w.started} started, {w.submitted} submitted
              </span>
            </li>
          ))}
        </ol>
      </div>
      <p aria-hidden className="flex justify-between pl-6 text-xs text-muted">
        <span>Week of {shortDay(weeks[0]?.weekStart ?? "1970-01-01")}</span>
        <span>This week</span>
      </p>
      <details className="text-sm">
        <summary className="tap cursor-pointer text-link underline">Show as a table</summary>
        <table className="mt-2 w-full text-left">
          <thead>
            <tr className="text-muted">
              <th className="py-1 font-medium">Week of</th>
              <th className="py-1 font-medium">Started</th>
              <th className="py-1 font-medium">Submitted</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((w) => (
              <tr key={w.weekStart} className="border-t border-line">
                <td className="py-1">{shortDay(w.weekStart)}</td>
                <td className="py-1">{w.started}</td>
                <td className="py-1">{w.submitted}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
