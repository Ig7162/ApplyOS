import type { ComponentProps } from "react";

export const cardClass = "rounded-2xl border border-line bg-card p-5";

/** A bordered region that groups related things. */
export function Card({ as: Tag = "div", className = "", ...props }: ComponentProps<"div"> & { as?: "div" | "section" | "article" | "aside" }) {
  return <Tag className={`${cardClass} ${className}`} {...props} />;
}
