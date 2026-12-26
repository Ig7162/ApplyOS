import { pageClass } from "@/components/ui/page";

const bar = "rounded-md bg-inset motion-safe:animate-pulse";

/** Static placeholder shown while a page's signed-in content streams in: a title and a few list rows. */
export function PageSkeleton() {
  return (
    <main aria-busy="true" className={pageClass}>
      <span className="sr-only">Loading…</span>
      <div className="flex flex-col gap-2">
        <div className={`h-7 w-40 ${bar}`} />
        <div className={`h-4 w-64 max-w-full ${bar}`} />
      </div>
      <div className="flex flex-col divide-y divide-line rounded-xl border border-line">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center justify-between gap-4 px-4 py-4">
            <div className="flex flex-col gap-2">
              <div className={`h-4 w-32 ${bar}`} />
              <div className={`h-3 w-52 max-w-full ${bar}`} />
            </div>
            <div className={`h-9 w-20 ${bar}`} />
          </div>
        ))}
      </div>
    </main>
  );
}
