"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, type ReactNode } from "react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { activeSection, hasOwnBottomBar, hasShell, isUnderMore, MORE_LINKS, SECTIONS, SIDEBAR_SECTIONS, type SectionId } from "./nav";

interface Slots {
  /** Needs-you count, streamed from the server. Rendered twice (sidebar and tab bar). */
  badge: ReactNode;
  /** The System link, for admins only. */
  admin: ReactNode;
  /** Server and auto-submit status chip. */
  status: ReactNode;
  /** The "Demo mode" pill while it is on. Rendered twice (sidebar and top bar). */
  demoPill: ReactNode;
  /** One-click demo mode switch, in the user menu. */
  demoToggle: ReactNode;
}

const Mark = () => (
  <Link href="/review" className="flex min-h-11 items-center gap-2.5">
    <span aria-hidden className="h-[22px] w-[22px] rounded-md bg-primary" />
    <span className="text-[0.9375rem] font-semibold text-ink">ApplyOS</span>
  </Link>
);

const item = "flex min-h-11 items-center rounded-md px-2.5 text-[0.8125rem] text-muted hover:bg-inset hover:text-ink aria-[current=page]:bg-inset aria-[current=page]:font-medium aria-[current=page]:text-ink";

function More({ pathname, admin, demoToggle, network }: { pathname: string; admin: ReactNode; demoToggle: ReactNode; network?: boolean }) {
  return (
    <>
      {network ? (
        <Link href="/network" aria-current={activeSection(pathname) === "network" ? "page" : undefined} className={item}>Network</Link>
      ) : null}
      {MORE_LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={pathname === l.href ? "page" : undefined} className={item}>
          {l.label}
        </Link>
      ))}
      {admin}
      <div className="mt-2 border-t border-line pt-2">
        <p className="px-2.5 pb-1.5 text-xs text-faint">Appearance</p>
        <ThemeToggle />
      </div>
      <div className="mt-2 flex flex-col border-t border-line pt-2">
        {demoToggle}
        <SignOutButton className={`${item} w-full text-left`} />
      </div>
    </>
  );
}

const ICON: Readonly<Record<SectionId, string>> = {
  review: "M4 12l5 5L20 6",
  jobs: "M4 8h16v11H4zM9 8V5h6v3",
  applications: "M6 4h12v16H6zM9 9h6M9 13h6",
  network: "M12 5a3 3 0 100 6 3 3 0 000-6zM5 20c1-4 4-5 7-5s6 1 7 5",
  profile: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21v-1c2-4 14-4 16 0v1",
};

/** Sidebar from `md` up; a top bar and a five-item tab bar on phones. */
export function AppNav({ badge, admin, status, demoPill, demoToggle }: Slots) {
  const pathname = usePathname();
  const menu = useRef<HTMLDetailsElement>(null);
  if (!hasShell(pathname)) return null;
  const active = activeSection(pathname);
  const underMore = isUnderMore(pathname);

  return (
    <>
      <div className="hidden w-54 shrink-0 border-r border-line md:block">
        <div className="sticky top-0 flex h-dvh flex-col gap-0.5 overflow-y-auto px-3 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-3">
            <Mark />
            {demoPill}
          </div>
          <nav aria-label="Main" className="flex flex-col gap-0.5">
            {SIDEBAR_SECTIONS.map((s) => (
              <Link key={s.id} href={s.href} aria-current={s.id === active ? "page" : undefined} className={`${item} justify-between`}>
                {s.label}
                {s.id === "review" ? badge : null}
              </Link>
            ))}
          </nav>
          {/* Keyed so that moving to a page inside More opens it. */}
          <details key={String(underMore)} open={underMore} className="group">
            <summary className={`${item} cursor-pointer list-none justify-between [&::-webkit-details-marker]:hidden ${underMore ? "font-medium text-ink" : ""}`}>
              More
              <span aria-hidden className="transition-transform group-open:rotate-90 motion-reduce:transition-none">›</span>
            </summary>
            <nav aria-label="More" className="mt-0.5 flex flex-col gap-0.5 pl-2">
              <More pathname={pathname} admin={admin} demoToggle={demoToggle} network />
            </nav>
          </details>
          <div className="mt-auto pt-4">{status}</div>
        </div>
      </div>

      <div className="sticky top-[env(safe-area-inset-top)] z-30 flex h-14 items-center justify-between border-b border-line bg-page pl-4 pr-16 md:hidden">
        <Mark />
        {demoPill}
        <details ref={menu} key={pathname}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center rounded-md px-3 text-[0.8125rem] font-medium text-muted">More</summary>
          <nav
            aria-label="More"
            className="absolute inset-x-0 top-14 flex max-h-[70dvh] flex-col gap-0.5 overflow-y-auto border-b border-line-strong bg-card p-3 shadow-lg"
            onClick={(e) => {
              if ((e.target as Element).closest("a")) menu.current?.removeAttribute("open");
            }}
          >
            <More pathname={pathname} admin={admin} demoToggle={demoToggle} />
          </nav>
        </details>
      </div>

      <nav
        aria-label="Main"
        className={`fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden ${hasOwnBottomBar(pathname) ? "max-sm:hidden" : ""}`}
      >
        {SECTIONS.map((s) => (
          <Link
            key={s.id}
            href={s.href}
            aria-current={s.id === active ? "page" : undefined}
            className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.6875rem] text-muted aria-[current=page]:font-semibold aria-[current=page]:text-link"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d={ICON[s.id]} />
            </svg>
            {s.label}
            {s.id === "review" ? <span className="absolute left-1/2 top-1 ml-2">{badge}</span> : null}
          </Link>
        ))}
      </nav>
      {/* Keeps the end of the page clear of the fixed tab bar. It sits after the content in the flex column. */}
      {hasOwnBottomBar(pathname) ? null : <div aria-hidden className="order-last h-14 shrink-0 md:hidden" />}
    </>
  );
}
