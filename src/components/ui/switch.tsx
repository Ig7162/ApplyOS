import { useId, type ComponentProps, type ReactNode } from "react";

type Props = Omit<ComponentProps<"input">, "type" | "role" | "children"> & { label: string; description?: ReactNode };

/**
 * A native checkbox with role="switch", so it posts with its form like any checkbox and its on/off state is announced
 * without extra ARIA.
 */
export function Switch({ label, description, className = "", ...props }: Props) {
  const id = useId();
  const descriptionId = description ? `${id}-description` : undefined;
  return (
    <div className={`flex items-start justify-between gap-4 ${className}`}>
      <div className="min-w-0">
        <label htmlFor={id} className="block text-[0.9375rem] font-medium">{label}</label>
        {description ? <p id={descriptionId} className="mt-0.5 text-[0.8125rem] leading-snug text-muted">{description}</p> : null}
      </div>
      {/* The 44px box is the target; the track is drawn inside it. */}
      <span className="relative inline-flex h-11 w-[52px] shrink-0 items-center">
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-describedby={descriptionId}
          className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full disabled:cursor-not-allowed"
          {...props}
        />
        <span aria-hidden className="h-[30px] w-[52px] rounded-full bg-control-off peer-checked:bg-accent peer-disabled:opacity-50" />
        <span aria-hidden className="absolute left-[3px] h-6 w-6 rounded-full bg-white transition-[left] peer-checked:left-[25px] motion-reduce:transition-none" />
      </span>
    </div>
  );
}
