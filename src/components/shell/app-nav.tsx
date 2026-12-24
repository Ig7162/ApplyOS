"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, type ReactNode } from "react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { activeSection, hasOwnBottomBar, hasShell, MORE_LINKS, SECTIONS, type SectionId } from "./nav";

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
    <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-brand-mark font-heading font-semibold text-[#042f2e]">A</span>
    <span className="font-heading text-lg font-semibold text-white">ApplyOS</span>
  </Link>
);

const moreLink = "flex min-h-11 items-center rounded-[10px] px-3 text-sm hover:bg-white/10";

function More({ pathname, admin, demoToggle }: { pathname: string; admin: ReactNode; demoToggle: ReactNode }) {
  return (
    <>
      {MORE_LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={pathname === l.href ? "page" : undefined} className={`${moreLink} aria-[current=page]:font-semibold aria-[current=page]:text-white`}>
          {l.label}
        </Link>
      ))}
      {admin}
      {demoToggle}
      <SignOutButton className={`${moreLink} w-full text-left`} />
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

  return (
    <>
      <div className="on-dark hidden w-60 shrink-0 bg-sidebar text-sidebar-ink md:block">
        <div className="sticky top-0 flex h-dvh flex-col gap-1.5 overflow-y-auto px-4 py-6">
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 pb-4">
            <Mark />
            {demoPill}
          </div>
          <nav aria-label="Main" className="flex flex-col gap-1.5">
            {SECTIONS.map((s) => (
              <Link
                key={s.id}
                href={s.href}
                aria-current={s.id === active ? "page" : undefined}
                className="flex min-h-11 items-center justify-between rounded-[10px] px-3 text-[0.9375rem] hover:bg-white/10 aria-[current=page]:bg-nav-active aria-[current=page]:font-medium aria-[current=page]:text-white"
              >
                {s.label}
                {s.id === "review" ? badge : null}
              </Link>
            ))}
          </nav>
          <nav aria-label="More" className="mt-4 flex flex-col border-t border-white/15 pt-3">
            <p className="px-3 pb-1 text-xs uppercase tracking-wide opacity-80">More</p>
            <More pathname={pathname} admin={admin} demoToggle={demoToggle} />
          </nav>
          <div className="mt-auto pt-4">{status}</div>
        </div>
      </div>

      <div className="on-dark sticky top-[env(safe-area-inset-top)] z-30 flex h-14 items-center justify-between bg-sidebar pl-4 pr-20 text-sidebar-ink md:hidden">
        <Mark />
        {demoPill}
        <details ref={menu} key={pathname} className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center rounded-[10px] px-3 text-sm font-medium">More</summary>
          <nav
            aria-label="More"
            className="absolute inset-x-0 top-14 flex max-h-[70dvh] flex-col overflow-y-auto border-t border-white/15 bg-sidebar p-3 shadow-lg"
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
        className={`on-dark fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 bg-sidebar pb-[env(safe-area-inset-bottom)] text-sidebar-ink md:hidden ${hasOwnBottomBar(pathname) ? "max-sm:hidden" : ""}`}
      >
        {SECTIONS.map((s) => (
          <Link
            key={s.id}
            href={s.href}
            aria-current={s.id === active ? "page" : undefined}
            className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.6875rem] aria-[current=page]:bg-nav-active aria-[current=page]:font-semibold aria-[current=page]:text-white"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d={ICON[s.id]} />
            </svg>
            {s.label}
            {s.id === "review" ? <span className="absolute right-1.5 top-1">{badge}</span> : null}
          </Link>
        ))}
      </nav>
      {/* Keeps the end of the page clear of the fixed tab bar. It sits after the content in the flex column. */}
      {hasOwnBottomBar(pathname) ? null : <div aria-hidden className="order-last h-14 shrink-0 md:hidden" />}
    </>
  );
}
