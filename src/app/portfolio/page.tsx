import { FeatureCard } from "@/components/ui/feature-card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { buttonClass } from "@/components/ui/button";
import { Suspense } from "react";
import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { PageSkeleton } from "@/components/page-skeleton";
import { CopyText } from "@/components/profile/copy-text";
import { gapHref, renderPortfolioHtml, renderReadme } from "@/domain/portfolio";
import { verifySession } from "@/lib/session";
import { polishAboutAction, ownSummaryAction } from "./actions";
import { loadPortfolio } from "./load";

type Params = Promise<Record<string, string | string[] | undefined>>;
const button = buttonClass("secondary");

async function PortfolioContent({ searchParams }: { searchParams: Params }) {
  const { userId } = await verifySession();
  const params = await searchParams;
  const showEmail = params.email === "1";
  const showGpa = params.gpa === "1";
  const loaded = await loadPortfolio(userId, { showEmail, showGpa });
  if (!loaded) {
    return (
      <EmptyState title="Nothing to show yet.">
        <Link href="/profile" className="text-link underline">Save your profile</Link> first.
      </EmptyState>
    );
  }
  const { portfolio, polish, polished } = loaded;
  const readme = renderReadme(portfolio);
  const query = `${showEmail ? "&email=1" : ""}${showGpa ? "&gpa=1" : ""}`;

  return (
    <>
      <div className="flex flex-wrap gap-3">
        <a href={`/portfolio/download?file=html${query}`} className={buttonClass("primary", "max-sm:w-full")}>Download portfolio</a>
        <a href={`/portfolio/download?file=readme${query}`} className={button}>Download GitHub README</a>
        <form action={polishAboutAction}><button type="submit" className={button}>Polish with AI</button></form>
        {polished ? <form action={ownSummaryAction}><button type="submit" className={button}>Use my own summary</button></form> : null}
      </div>
      {polish?.state === "QUEUED" ? <p role="status" className="text-sm">Writing your About. Reload in a minute.</p> : null}
      {polish?.state === "FAILED" ? <p role="alert" className="text-sm text-danger-ink">The AI version did not work this time. Your own summary is shown.</p> : null}
      <form method="get" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span className="text-muted">Also show:</span>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="email" value="1" defaultChecked={showEmail} /> Email contact button</label>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="gpa" value="1" defaultChecked={showGpa} /> GPA</label>
        <button type="submit" className={buttonClass("ghost")}>Update preview</button>
      </form>
      <iframe title="Portfolio preview" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={renderPortfolioHtml(portfolio)} className="h-[60vh] w-full rounded-xl border border-line-strong bg-white" />
      {portfolio.gaps.length > 0 ? (
        <FeatureCard collapsible title="To improve" status={`${portfolio.gaps.length} ${portfolio.gaps.length === 1 ? "suggestion" : "suggestions"}`}>
          <ul className="divide-y divide-line text-sm">
            {portfolio.gaps.map((g, i) => (
              <li key={i} className="flex items-center justify-between gap-3 py-1">
                <span className="min-w-0 break-words">{g}</span>
                <Link href={gapHref(g)} className="tap shrink-0 text-link underline">Fix<span className="sr-only">: {g}</span></Link>
              </li>
            ))}
          </ul>
        </FeatureCard>
      ) : null}
      <FeatureCard collapsible title="How to publish it" status="ApplyOS never publishes anything for you">
        <ol className="list-decimal pl-5 text-sm">
          <li>On GitHub, create a public repository named your-username.github.io.</li>
          <li>Add the downloaded page to it, named index.html. It appears at that address after a minute or two.</li>
          <li>For your profile page, create a public repository named exactly your username and paste the README into it.</li>
        </ol>
        <p className="text-sm text-muted">
          Read it first: anything you publish can be copied and indexed. With the email button on, your address is in the page source.
        </p>
      </FeatureCard>
      <FeatureCard collapsible title="GitHub profile README" status="Preview and copy">
        <CopyText text={readme} label="Copy README" />
        <pre className="max-h-96 overflow-auto rounded-lg bg-inset p-3 text-xs whitespace-pre-wrap">{readme}</pre>
      </FeatureCard>
    </>
  );
}

export default function PortfolioPage({ searchParams }: { searchParams: Params }) {
  return (
    <main className={`${pageClass} !max-w-3xl`}>
      <PageHeader
        title="Portfolio"
        subtitle="A page and GitHub README built from your profile. Private until you publish it."
        actions={<Link href="/profile" className={buttonClass("secondary")}>Back to profile</Link>}
      />
      <Suspense fallback={<PageSkeleton />}>
        <PortfolioContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
