export const Initial = ({ name }: { name: string }) => (
  <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-inset font-semibold text-ink">
    {name.trim().charAt(0).toUpperCase()}
  </span>
);
