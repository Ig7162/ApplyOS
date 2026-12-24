export const Initial = ({ name }: { name: string }) => (
  <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-soft font-heading font-semibold text-link">
    {name.trim().charAt(0).toUpperCase()}
  </span>
);
