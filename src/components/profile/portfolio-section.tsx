import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";

const button = buttonClass("secondary");

/** A plain GET form: the choices travel with the download and are stored nowhere. */
export function PortfolioSection() {
  return (
    <section aria-labelledby="portfolio-title" className={`${cardClass} flex flex-col gap-3`}>
      <h2 id="portfolio-title" className="text-lg font-semibold">Portfolio</h2>
      <p className="text-sm">A portfolio page and GitHub README built from your profile. Nothing is published for you.</p>
      <form action="/portfolio/download" method="get" className="flex flex-col gap-3">
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="email" value="1" /> Show my email behind a contact button (page only)</label>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name="gpa" value="1" /> Show my GPA</label>
        <div className="flex flex-wrap gap-3">
          <button type="submit" name="file" value="html" className={button}>Download portfolio.html</button>
          <button type="submit" name="file" value="readme" className={button}>Download README.md</button>
          <Link href="/portfolio" className="inline-flex min-h-11 items-center text-sm text-link underline">Preview and gaps</Link>
        </div>
      </form>
    </section>
  );
}
