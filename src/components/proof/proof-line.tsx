import type { ProofView } from "@/lib/proof-view";

const summary = "flex min-h-11 cursor-pointer items-center text-sm text-link";

/** "42 of 42 required answers checked", what was checked per page, and the picture of the form. */
export function ProofLine({ view }: { view: ProofView | null }) {
  if (!view) return <p className="text-sm text-warn-ink">Filled, not checked yet.</p>;
  if (view.notApplication) return <p className="text-sm text-warn-ink"><span className="font-medium">Not the application yet.</span> {view.problems.join(" ")} Open it to go on.</p>;
  return (
    <section aria-label="Form check" className="flex flex-col gap-1">
      {view.proven ? (
        <p className="text-sm">
          <span className="font-medium">{view.line}</span> <span className="text-muted">· {view.when}</span>
        </p>
      ) : (
        <p className="text-sm text-warn-ink">
          <span className="font-medium">Filled, not checked yet.</span> {view.problems.join(" ")} <span className="text-muted">{view.line} · {view.when}</span>
        </p>
      )}
      {view.pages.length > 0 ? (
        <details open={!view.proven}>
          <summary className={summary}>What was checked</summary>
          <div className="flex flex-col gap-2 pb-2">
            {view.pages.map((p) => (
              <div key={p.page} className="text-sm">
                {view.pages.length > 1 ? <p className="text-xs text-faint">Page {p.page}</p> : null}
                <ul className="flex flex-col gap-1">
                  {p.open.map((f, i) => (
                    <li key={`open-${i}`} className="break-words text-warn-ink">! {f.label} {f.why}</li>
                  ))}
                  {p.checked.map((label, i) => (
                    <li key={i} className="break-words text-muted">✓ {label}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      ) : null}
      {view.pictures.length > 0 ? (
        <details>
          <summary className={summary}>See the form</summary>
          <div className="flex flex-col gap-2 pb-2">
            {view.pictures.map((url, i) => (
              // A private, signed, short-lived link: the image optimizer must not fetch or keep it.
              // eslint-disable-next-line @next/next/no-img-element
              <img key={url} src={url} loading="lazy" alt={`The filled form, picture ${i + 1} of ${view.pictures.length}`} className="w-full rounded-lg border border-line bg-white" />
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}
