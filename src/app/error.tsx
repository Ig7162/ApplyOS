"use client";

import { Button } from "@/components/ui/button";
import { pageClass } from "@/components/ui/page";

/** Never shows the error itself: it can carry internal or personal details. */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className={pageClass}>
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-line bg-card p-5">
        <h1 className="text-base font-semibold">This page didn&apos;t load</h1>
        <p className="text-sm text-muted">Something went wrong on our side. Try again in a moment.</p>
        <Button variant="primary" onClick={() => retry()}>Try again</Button>
      </div>
    </main>
  );
}
