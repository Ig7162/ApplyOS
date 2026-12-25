/** Where each entry of the app shell points, and which one a path belongs to. */
export type SectionId = "review" | "jobs" | "applications" | "network" | "profile";

/** The phone tab bar, in order. */
export const SECTIONS: readonly { id: SectionId; label: string; href: string }[] = [
  { id: "review", label: "Review", href: "/review" },
  { id: "applications", label: "Applications", href: "/applications" },
  { id: "jobs", label: "Jobs", href: "/jobs" },
  { id: "network", label: "Network", href: "/network" },
  { id: "profile", label: "Profile", href: "/profile" },
];

/** The sidebar keeps the four everyday sections; Network lives under More there. */
export const SIDEBAR_SECTIONS = SECTIONS.filter((s) => s.id !== "network");

export const MORE_LINKS: readonly { label: string; href: string }[] = [
  { label: "Review all", href: "/review/batch" },
  { label: "Watchlist", href: "/jobs/watchlist" },
  { label: "Outreach", href: "/outreach" },
  { label: "Insights", href: "/insights" },
  { label: "Job fit", href: "/job-fit" },
  { label: "Skills", href: "/skills" },
  { label: "ATS mirror", href: "/ats-mirror" },
  { label: "Portfolio", href: "/portfolio" },
  { label: "Phone app", href: "/profile?tab=automation#phone" },
];

export const activeSection = (pathname: string): SectionId | null =>
  SECTIONS.find((s) => pathname === s.href || pathname.startsWith(`${s.href}/`))?.id ?? null;

/** Signed-out pages and the redirect at "/" have no shell. */
export const hasShell = (pathname: string): boolean => !["/", "/login", "/signup"].includes(pathname);

/** Pages with their own bottom action bar on a phone: the tab bar is not stacked under it. */
export const hasOwnBottomBar = (pathname: string): boolean => pathname === "/review/batch" || /^\/applications\/[^/]+\/(live|ready)$/.test(pathname);

/** Whether the sidebar's More group holds the page being shown. */
export const isUnderMore = (pathname: string): boolean =>
  activeSection(pathname) === "network" || pathname === "/system" || MORE_LINKS.some((l) => l.href === pathname);
