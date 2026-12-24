export type StatTone = "needs-you" | "active" | "submitted" | "plain";

const TONE: Readonly<Record<StatTone, string>> = {
  "needs-you": "bg-warn text-warn-ink",
  active: "bg-teal-badge text-teal-badge-ink",
  submitted: "bg-indigo-badge text-indigo-badge-ink",
  plain: "border border-line bg-card text-muted [&>dd]:text-ink",
};

/** One number with its label. Use inside a <dl>. */
export function StatCard({ label, value, tone = "plain" }: { label: string; value: number | string; tone?: StatTone }) {
  return (
    <div className={`flex flex-col rounded-[14px] px-4 py-4 ${TONE[tone]}`}>
      <dt className="text-[0.8125rem]">{label}</dt>
      <dd className="mt-1 font-heading text-3xl font-semibold">{value}</dd>
    </div>
  );
}
