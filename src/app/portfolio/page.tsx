import { Suspense } from "react";
import Link from "next/link";
import { CopyText } from "@/components/profile/copy-text";
import { renderPortfolioHtml, renderReadme } from "@/domain/portfolio";
import { verifySession } from "@/lib/session";
import { polishAboutAction, ownSummaryAction } from "./actions";
import { loadPortfolio } from "./load";

type Params = Promise<Record<string, string | string[] | undefined>>;
const button = "tap rounded-md border border-zinc-300 px-3 py-1 text-sm dark:border-zinc-700";

async function PortfolioContent({ searchParams }: { searchParams: Params }) {
  const { userId } = await verifySession();
  const params = await searchParams;
  const showEmail = params.email === "1";
  const showGpa = params.gpa === "1";
  const loaded = await loadPortfolio(userId, { showEmail, showGpa });
  if (!loaded) {
    return (
      <p className="text-sm">
        <Link href="/profile" className="underline">Save your profile</Link> first.
      </p>
    );
  }
  const { portfolio, polish, polished } = loaded;
  const readme = renderReadme(portfolio);
  const query = `${showEmail ? "&email=1" : ""}${showGpa ? "&gpa=1" : ""}`;

  return (
    <>
      <form method="get" className="flex flex-wrap items-center gap-4 text-sm">
        <label><input type="checkbox" name="email" value="1" defaultChecked={showEmail} /> Email contact button</label>
        <label><input type="checkbox" name="gpa" value="1" defaultChecked={showGpa} /> GPA</label>
        <button type="submit" className={button}>Update preview</button>
      </form>
      <div className="flex flex-wrap gap-3">
        <a href={`/portfolio/download?file=html${query}`} className={button}>Download portfolio.html</a>
        <a href={`/portfolio/download?file=readme${query}`} className={button}>Download README.md</a>
        <form action={polishAboutAction}><button type="submit" className={button}>Polish with AI</button></form>
        {polished ? <form action={ownSummaryAction}><button type="submit" className={button}>Use my own summary</button></form> : null}
      </div>
      {polish?.state === "QUEUED" ? <p role="status" className="text-sm">Writing your About. Reload in a minute.</p> : null}
      {polish?.state === "FAILED" ? <p role="alert" className="text-sm text-red-600">Polish did not work ({polish.code}). Your own summary is shown.</p> : null}
      {portfolio.gaps.length > 0 ? (
        <section aria-labelledby="gaps-title">
          <h2 id="gaps-title" className="text-lg font-semibold">To improve</h2>
          <ul className="list-disc pl-5 text-sm">{portfolio.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
        </section>
      ) : null}
      <iframe title="Portfolio preview" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={renderPortfolioHtml(portfolio)} className="h-[70vh] w-full rounded-md border border-zinc-300 dark:border-zinc-700" />
      <section aria-labelledby="readme-title" className="flex flex-col gap-2">
        <h2 id="readme-title" className="text-lg font-semibold">GitHub profile README</h2>
        <CopyText text={readme} label="Copy README" />
        <pre className="max-h-96 overflow-auto rounded-md border border-zinc-300 p-3 text-xs whitespace-pre-wrap dark:border-zinc-700">{readme}</pre>
      </section>
    </>
  );
}

export default function PortfolioPage({ searchParams }: { searchParams: Params }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Portfolio preview</h1>
        <Link href="/profile" className="tap text-sm underline">Back to profile</Link>
      </header>
      <p className="text-sm">
        Private to you. To publish it, see <code>docs/portfolio.md</code>.
      </p>
      <Suspense fallback={<p className="text-sm">Loading…</p>}>
        <PortfolioContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
