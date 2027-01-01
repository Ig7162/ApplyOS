/** A readable stand-in for a company whose name is not stored. Display only: the slug itself is never changed. */
const RECRUITING = /[-_]?(early[-_]?careers?|new[-_]?grads?|university[-_]?(recruiting|hiring))$/i;
const SEPARATED = /[-_](careers|jobs|20[2-3]\d)$/i;
const YEAR = /20[2-3]\d$/;

export function tidySlug(slug: string): string {
  let rest = slug;
  for (;;) {
    const noYear = rest.replace(YEAR, "");
    // A year glued to a word may be part of the name; one behind a recruiting word is not.
    const next = (noYear !== rest && RECRUITING.test(noYear) ? noYear : rest).replace(RECRUITING, "").replace(SEPARATED, "");
    if (next === rest || next.length < 3) break;
    rest = next;
  }
  return rest.split(/[-_]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") || slug;
}
