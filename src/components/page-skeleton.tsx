/** Static placeholder shown while a page's signed-in content streams in. */
export function PageSkeleton() {
  return (
    <main aria-busy="true" className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-8">
      <span className="sr-only">Loading…</span>
      <div className="h-8 w-48 animate-pulse rounded-md bg-zinc-200 dark:bg-zinc-800" />
      <div className="h-32 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-32 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
    </main>
  );
}
