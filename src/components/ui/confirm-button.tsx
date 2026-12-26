"use client";

import type { ComponentProps } from "react";

/** A submit button for something that cannot be undone: asks first, and nothing is posted on "Cancel". */
export function ConfirmButton({ message, onClick, ...props }: ComponentProps<"button"> & { message: string }) {
  return (
    <button
      type="submit"
      {...props}
      onClick={(e) => {
        onClick?.(e);
        if (!window.confirm(message)) e.preventDefault();
      }}
    />
  );
}
