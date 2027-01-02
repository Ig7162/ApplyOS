import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { RegisterServiceWorker } from "@/components/pwa/register-sw";
import { SprintStrip } from "@/components/sprint/sprint-strip";
import { AppNav } from "@/components/shell/app-nav";
import { DemoMenuToggle, DemoPill, NeedsYouBadge, StatusChip, SubmitLockPill, SystemLink, VacationPill } from "@/components/shell/shell-slots";
import { THEME_SCRIPT } from "@/domain/theme";
import { getSession } from "@/lib/session";
import "./globals.css";

const geist = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "ApplyOS",
  description: "Review and finish job applications.",
  applicationName: "ApplyOS",
  appleWebApp: { capable: true, title: "ApplyOS", statusBarStyle: "default" },
  icons: { apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }] },
  // Next emits only the standard name; older iOS reads the Apple one.
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Lets the page reach the screen edges; globals.css pads for the notch and the home indicator.
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geist.variable} ${geistMono.variable} h-full antialiased`}
      // The theme script below sets data-theme before React hydrates.
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col md:flex-row">
        <Suspense fallback={<div aria-hidden className="hidden w-54 shrink-0 border-r border-line md:block" />}>
          <AppNav
            // Never redirects. While prerendering there is no request, which reads as signed out.
            signedIn={getSession().then(Boolean, () => false)}
            badge={<Suspense fallback={null}><NeedsYouBadge /></Suspense>}
            admin={<Suspense fallback={null}><SystemLink /></Suspense>}
            status={<Suspense fallback={null}><StatusChip /></Suspense>}
            demoPill={<Suspense fallback={null}><DemoPill /><SubmitLockPill /><VacationPill /></Suspense>}
            demoToggle={<Suspense fallback={null}><DemoMenuToggle /></Suspense>}
          />
        </Suspense>
        <div className="flex min-w-0 flex-1 flex-col">
          <Suspense fallback={null}>
            <SprintStrip />
          </Suspense>
          <Suspense>{children}</Suspense>
        </div>
        {/* Reads the path, so it needs a boundary on dynamic routes. */}
        <Suspense fallback={null}>
          <NotificationBell />
        </Suspense>
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
