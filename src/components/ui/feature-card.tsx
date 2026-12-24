"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { cardClass } from "./card";

/** Whether a link points at this card's anchor on the page being shown. */
export function linksTo(href: string, id: string, here: string): boolean {
  const to = new URL(href, here);
  const from = new URL(here);
  return to.origin === from.origin && to.pathname === from.pathname && to.hash === `#${id}`;
}

export interface FeatureCardProps {
  title: ReactNode;
  /** One line that says where this stands; visible while collapsed. */
  status?: ReactNode;
  badge?: ReactNode;
  /** The card's main button. In a collapsible card it follows the content, since a summary cannot hold controls. */
  action?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  /** Anchor. A link to it opens a collapsed card. */
  id?: string;
  level?: 2 | 3;
  className?: string;
  children?: ReactNode;
}

/**
 * The one header every feature card uses: title, status line, action. Collapsed content stays mounted, so forms keep
 * what was typed and are posted as before.
 */
export function FeatureCard({ title, status, badge, action, collapsible = false, defaultOpen = false, id, level = 2, className = "", children }: FeatureCardProps) {
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  // Only the first value counts: a refresh must not close or reopen what the user chose.
  const [initialOpen] = useState(defaultOpen);
  const Heading = level === 2 ? "h2" : "h3";

  useEffect(() => {
    if (!collapsible) return;
    const open = () => {
      if (details.current) details.current.open = true;
    };
    const fromHash = () => {
      const target = window.location.hash ? document.getElementById(window.location.hash.slice(1)) : null;
      if (target && root.current?.contains(target)) open();
    };
    // Client-side navigation changes the hash without a hashchange event.
    const fromClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (id && link instanceof HTMLAnchorElement && linksTo(link.href, id, window.location.href)) open();
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    document.addEventListener("click", fromClick);
    return () => {
      window.removeEventListener("hashchange", fromHash);
      document.removeEventListener("click", fromClick);
    };
  }, [collapsible, id]);

  // The browser cannot point at an invalid field inside a closed card: open it, then report again.
  function onInvalid(e: FormEvent) {
    const box = details.current;
    if (!box || box.open) return;
    box.open = true;
    const field = e.target as HTMLInputElement;
    setTimeout(() => field.reportValidity(), 50);
  }

  const head = (
    <span className="min-w-0 flex-1">
      <Heading id={titleId} className="text-[1.0625rem] font-semibold">{title}</Heading>
      {status ? <span className="mt-0.5 block text-sm text-muted">{status}</span> : null}
    </span>
  );

  return (
    <section ref={root} id={id} aria-labelledby={titleId} className={`${cardClass} ${className}`}>
      {collapsible ? (
        <details ref={details} open={initialOpen} onInvalidCapture={onInvalid} className="group/card">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden">
            {head}
            {badge}
            <span aria-hidden className="shrink-0 text-muted transition-transform group-open/card:rotate-90 motion-reduce:transition-none">▸</span>
          </summary>
          <div className="flex flex-col gap-4 pt-4">
            {children}
            {action ? <div className="flex flex-wrap gap-2">{action}</div> : null}
          </div>
        </details>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {head}
            {badge}
            {action}
          </div>
          {children}
        </div>
      )}
    </section>
  );
}

/** A small "What is this?" disclosure for explanations nobody needs every visit. */
export function Explain({ label = "What is this?", children }: { label?: string; children: ReactNode }) {
  return (
    <details className="text-sm">
      <summary className="tap cursor-pointer text-link underline">{label}</summary>
      <div className="mt-2 flex max-w-[65ch] flex-col gap-2 text-muted">{children}</div>
    </details>
  );
}
