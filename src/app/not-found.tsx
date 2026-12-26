import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { pageClass } from "@/components/ui/page";

export default function NotFound() {
  return (
    <main className={pageClass}>
      <div className="flex flex-col items-start gap-3 rounded-xl border border-line bg-card p-5">
        <h1 className="text-base font-semibold">Page not found</h1>
        <p className="text-sm text-muted">It may have been removed, or the link is wrong.</p>
        <Link href="/review" className={buttonClass("primary")}>Back to Review</Link>
      </div>
    </main>
  );
}
