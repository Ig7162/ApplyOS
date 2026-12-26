/** A fit score out of 100 in a ring; the number carries the meaning, the ring colour only repeats it. */
export function FitRing({ score }: { score: number }) {
  const ring = score >= 80 ? "border-ink/60" : score >= 70 ? "border-ink/30" : "border-line-strong";
  return (
    <span title="Fit score out of 100" className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-[3px] font-mono text-[0.8125rem] font-medium ${ring}`}>
      <span className="sr-only">Fit score </span>
      {score}
    </span>
  );
}
