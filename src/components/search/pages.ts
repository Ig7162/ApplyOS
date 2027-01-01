/** The pages the search box jumps to. */
import { MORE_LINKS, SECTIONS } from "@/components/shell/nav";
import { wordsMatch, type SearchHit } from "@/domain/search";

const EXTRA: ReadonlyArray<{ label: string; href: string }> = [
  { label: "Answer questions", href: "/review/questions" },
  { label: "Add a job link", href: "/applications" },
  { label: "Copy my details", href: "/my-details" },
  { label: "Never ask me again", href: "/setup" },
];

export const PAGES: readonly SearchHit[] = [
  ...SECTIONS.map((s) => ({ label: s.id === "review" ? "Today (Review)" : s.label, href: s.href })),
  ...EXTRA,
  ...MORE_LINKS,
].map((p) => ({ group: "Pages", href: p.href, title: p.label, detail: "" }));

/** With nothing typed, the first few; else every page that matches. */
export const matchPages = (q: string): SearchHit[] => (q.trim() ? PAGES.filter((p) => wordsMatch(p.title, q)) : PAGES.slice(0, 7));
