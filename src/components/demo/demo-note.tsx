import { cardClass } from "@/components/ui/card";

/** Stands where an editor would be. An editor is never prefilled with stand-in values: saving it would keep them. */
export function DemoNote({ children }: { children: React.ReactNode }) {
  return <p className={`${cardClass} text-sm text-muted`}>Demo mode: {children}</p>;
}
