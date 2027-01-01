"use client";

import { useState, type ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import { menuItemClass } from "@/components/ui/menu-item";

export const dockButton = (primary = false) => buttonClass(primary ? "primary" : "secondary", "min-w-0 flex-1 px-1! text-[0.8125rem] whitespace-nowrap");

export interface DockAction {
  label: string;
  run: () => void;
}

/** The one row of buttons under the full-screen picture, with the rest behind "More". */
export function PhoneDock({ children, more, extra }: { children: ReactNode; more: DockAction[]; extra?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {open ? (
        <div className="flex max-h-[40dvh] flex-col overflow-y-auto overscroll-contain rounded-xl border border-line-strong p-1.5">
          {more.map((a) => (
            <button
              key={a.label}
              type="button"
              className={menuItemClass}
              onClick={() => {
                setOpen(false);
                a.run();
              }}
            >
              {a.label}
            </button>
          ))}
          {extra}
        </div>
      ) : null}
      <div role="group" aria-label="Live view controls" className="flex gap-1.5">
        {children}
        <button type="button" className={buttonClass("secondary", "w-11 shrink-0 px-0!")} aria-label="More" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span aria-hidden>⋯</span>
        </button>
      </div>
    </>
  );
}
