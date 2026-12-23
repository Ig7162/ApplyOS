import type { ComponentProps } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const VARIANT: Readonly<Record<ButtonVariant, string>> = {
  primary: "bg-primary text-on-primary font-semibold hover:bg-primary-hover",
  secondary: "border border-line-strong bg-card text-secondary-ink font-medium hover:bg-soft",
  ghost: "text-link font-medium hover:bg-soft",
  danger: "text-danger-ink font-medium hover:bg-danger",
};

/** Classes for a button or a link that looks like one. Always at least 44px tall. */
export function buttonClass(variant: ButtonVariant = "secondary", extra = ""): string {
  return `inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] px-4 text-sm disabled:cursor-not-allowed disabled:opacity-60 ${VARIANT[variant]} ${extra}`.trim();
}

export function Button({ variant = "secondary", className = "", type = "button", ...props }: ComponentProps<"button"> & { variant?: ButtonVariant }) {
  return <button type={type} className={buttonClass(variant, className)} {...props} />;
}
