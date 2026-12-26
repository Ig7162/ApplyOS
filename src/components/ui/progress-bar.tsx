export function ProgressBar({ label, value, className = "w-full" }: { label: string; value: number; className?: string }) {
  const percent = Math.round(Math.min(100, Math.max(0, value)));
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className={`h-2 overflow-hidden rounded-full bg-track ${className}`}>
      <div className="h-2 rounded-full bg-primary" style={{ width: `${percent}%` }} />
    </div>
  );
}
