import type { JobCriteria } from "@/db/types";

/**
 * LinkedIn and Indeed block automated reading and ban accounts that do it, so ApplyOS never fetches them. These are
 * plain search links the user opens in their own browser; they paste a job's link back into ApplyOS to queue it.
 */

export interface SearchLink {
  readonly label: string;
  readonly site: "LinkedIn" | "Indeed";
  readonly url: string;
}

function booleanQuery(keywords: readonly string[]): string {
  return keywords.map((k) => (/\s/.test(k) ? `"${k}"` : k)).join(" OR ");
}

export function buildSearchLinks(criteria: JobCriteria): SearchLink[] {
  const q = booleanQuery(criteria.titleKeywords.slice(0, 6));
  const places: Array<{ label: string; text: string; remote: boolean }> = criteria.cities.slice(0, 6).map((c) => ({
    label: c,
    text: criteria.states[0] ? `${c}, ${criteria.states[0]}` : c,
    remote: false,
  }));
  if (criteria.includeRemote) places.push({ label: "Remote (US)", text: "United States", remote: true });

  const links: SearchLink[] = [];
  for (const p of places) {
    const li = new URL("https://www.linkedin.com/jobs/search/");
    li.searchParams.set("keywords", q);
    li.searchParams.set("location", p.text);
    li.searchParams.set("f_E", "2,3");
    li.searchParams.set("f_TPR", "r604800");
    if (p.remote) li.searchParams.set("f_WT", "2");
    links.push({ site: "LinkedIn", label: p.label, url: li.toString() });

    const ind = new URL("https://www.indeed.com/jobs");
    ind.searchParams.set("q", p.remote ? `${q} remote` : q);
    ind.searchParams.set("l", p.remote ? "" : p.text);
    ind.searchParams.set("fromage", "7");
    ind.searchParams.set("explvl", "entry_level");
    links.push({ site: "Indeed", label: p.label, url: ind.toString() });
  }
  return links;
}
