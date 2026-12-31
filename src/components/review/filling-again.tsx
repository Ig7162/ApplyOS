/** The forms the user said look good, while they are being filled again. */
export function FillingAgain({ companies }: { companies: readonly string[] }) {
  if (companies.length === 0) return null;
  return (
    <p role="status" className="flex items-start gap-2 text-sm text-muted">
      <span aria-hidden className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-success-solid" />
      <span>Filling again: {companies.join(", ")}. {companies.length === 1 ? "It comes" : "They come"} back here when Submit is ready.</span>
    </p>
  );
}
