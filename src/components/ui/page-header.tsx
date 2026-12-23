import type { ReactNode } from "react";

export function PageHeader({ title, subtitle, eyebrow, actions }: { title: string; subtitle?: ReactNode; eyebrow?: ReactNode; actions?: ReactNode }) {
  return (
    // The right padding keeps actions clear of the notification bell fixed in that corner.
    <header className="flex flex-wrap items-end justify-between gap-4 md:pr-12">
      <div className="min-w-0">
        {eyebrow ? <p className="mb-1.5 text-sm text-muted">{eyebrow}</p> : null}
        <h1 className="text-[1.75rem] font-semibold tracking-tight sm:text-[2.125rem]">{title}</h1>
        {subtitle ? <p className="mt-1.5 text-[0.9375rem] text-muted">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2.5">{actions}</div> : null}
    </header>
  );
}
