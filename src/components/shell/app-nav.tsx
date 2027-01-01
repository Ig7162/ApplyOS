"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { use, useRef, type ReactNode } from "react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SearchBox, SearchTrigger } from "@/components/search/search-box";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { activeSection, hasOwnBottomBar, hasShell, isUnderMore, MORE_LINKS, PUBLIC_DOCS, SECTIONS, type SectionId } from "./nav";

interface Slots {
  /** Read only on the public pages, which have no shell for a visitor. */
  signedIn: Promise<boolean>;
  /** Needs-you count, streamed from the server. Rendered twice (sidebar and tab bar). */
  badge: ReactNode;
  /** The System link, for admins only. */
  admin: ReactNode;
  /** Server and auto-submit status chip. */
  status: ReactNode;
  /** The "Demo mode" and "Submit locked" pills while they are on. Rendered twice (sidebar and top bar). */
  demoPill: ReactNode;
  /** One-click demo mode switch, in the user menu. */
  demoToggle: ReactNode;
}

const Mark = () => (
  <Link href="/review" className="flex min-h-11 items-center gap-2.5">
    <Image src="/icons/mark.svg" alt="" width={22} height={22} unoptimized className="rounded-md" />
    <span className="text-[0.9375rem] font-semibold text-ink">ApplyOS</span>
  </Link>
);

const item = "flex min-h-11 items-center rounded-md px-2.5 text-[0.8125rem] text-muted hover:bg-inset hover:text-ink aria-[current=page]:bg-inset aria-[current=page]:font-medium aria-[current=page]:text-ink";

function More({ pathname, admin, demoToggle }: { pathname: string; admin: ReactNode; demoToggle: ReactNode }) {
  return (
    <>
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
  profile: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21v-1c2-4 14-4 16 0v1",
};

const tab = "relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.6875rem] text-muted";

const Glyph = ({ d }: { d: string }) => (
  <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

/** The More menu on phones: the fifth tab, or a top bar button on pages whose own bar replaces the tabs. */
function MoreMenu({ pathname, admin, demoToggle, asTab }: { pathname: string; admin: ReactNode; demoToggle: ReactNode; asTab?: boolean }) {
  const menu = useRef<HTMLDetailsElement>(null);
  return (
    <details ref={menu} key={pathname}>
      {asTab ? (
        <summary className={`${tab} cursor-pointer list-none [&::-webkit-details-marker]:hidden ${isUnderMore(pathname) ? "font-semibold !text-link" : ""}`}>
          <Glyph d="M5 12h.01M12 12h.01M19 12h.01" />
          More
        </summary>
      ) : (
        <summary className="flex min-h-11 cursor-pointer list-none items-center rounded-md px-3 text-[0.8125rem] font-medium text-muted">More</summary>
      )}
      <nav
        aria-label="More"
        className={`absolute inset-x-0 flex max-h-[70dvh] flex-col gap-0.5 overflow-y-auto border-line-strong bg-card p-3 shadow-lg ${asTab ? "bottom-full border-t" : "top-14 border-b"}`}
        onClick={(e) => {
          if ((e.target as Element).closest("a")) menu.current?.removeAttribute("open");
        }}
      >
        <More pathname={pathname} admin={admin} demoToggle={demoToggle} />
      </nav>
    </details>
  );
}

/** Sidebar from `md` up; a top bar and a five-item tab bar on phones. */
export function AppNav({ signedIn, badge, admin, status, demoPill, demoToggle }: Slots) {
  const pathname = usePathname();
  if (!hasShell(pathname)) return null;
  if (PUBLIC_DOCS.includes(pathname) && !use(signedIn)) return null;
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
          <SearchTrigger className={`${item} justify-between`} />
          <nav aria-label="Main" className="flex flex-col gap-0.5">
            {SECTIONS.map((s) => (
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
              <More pathname={pathname} admin={admin} demoToggle={demoToggle} />
            </nav>
          </details>
          <div className="mt-auto pt-4">{status}</div>
        </div>
      </div>

      <div className="sticky top-[env(safe-area-inset-top)] z-30 flex h-14 items-center justify-between border-b border-line bg-page pl-4 pr-16 md:hidden">
        <Mark />
        {demoPill}
        <div className="flex items-center gap-1">
          <SearchTrigger compact className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted" />
          {hasOwnBottomBar(pathname) ? <MoreMenu pathname={pathname} admin={admin} demoToggle={demoToggle} /> : null}
        </div>
      </div>
      <SearchBox />

      <nav
        aria-label="Main"
        className={`fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden ${hasOwnBottomBar(pathname) ? "max-sm:hidden" : ""}`}
      >
        {SECTIONS.map((s) => (
          <Link
            key={s.id}
            href={s.href}
            aria-current={s.id === active ? "page" : undefined}
            className={`${tab} aria-[current=page]:font-semibold aria-[current=page]:text-link`}
          >
            <Glyph d={ICON[s.id]} />
            {s.label}
            {s.id === "review" ? <span className="absolute left-1/2 top-1 ml-2">{badge}</span> : null}
          </Link>
        ))}
        <MoreMenu pathname={pathname} admin={admin} demoToggle={demoToggle} asTab />
      </nav>
      {/* Keeps the end of the page clear of the fixed tab bar. It sits after the content in the flex column. */}
      {hasOwnBottomBar(pathname) ? null : <div aria-hidden className="order-last h-14 shrink-0 md:hidden" />}
    </>
  );
}
