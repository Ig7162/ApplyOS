export type StatTone = "needs-you" | "active" | "submitted" | "plain";

const TONE: Readonly<Record<StatTone, string>> = {
  "needs-you": "[&>dd]:text-warn-ink",
  active: "[&>dd]:text-success-ink",
  submitted: "[&>dd]:text-indigo-badge-ink",
  plain: "[&>dd]:text-ink",
};

/** One number with its label. Use inside a <dl>. */
export function StatCard({ label, value, tone = "plain" }: { label: string; value: number | string; tone?: StatTone }) {
  return (
    <div className={`flex flex-col rounded-xl border border-line bg-card px-4 py-3 ${TONE[tone]}`}>
      <dt className="text-[0.8125rem] text-muted">{label}</dt>
      <dd className="mt-1 font-mono text-[1.375rem] font-medium">{value}</dd>
    </div>
  );
}
