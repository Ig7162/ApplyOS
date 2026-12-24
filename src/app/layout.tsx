import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Geist_Mono, Inter, Space_Grotesk } from "next/font/google";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { RegisterServiceWorker } from "@/components/pwa/register-sw";
import { AppNav } from "@/components/shell/app-nav";
import { DemoMenuToggle, DemoPill, NeedsYouBadge, StatusChip, SystemLink } from "@/components/shell/shell-slots";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const spaceGrotesk = Space_Grotesk({
  variable: "--font-space-grotesk",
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
    { media: "(prefers-color-scheme: light)", color: "#134e4a" },
    { media: "(prefers-color-scheme: dark)", color: "#0f3a37" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${spaceGrotesk.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col md:flex-row">
        <Suspense fallback={<div aria-hidden className="hidden w-60 shrink-0 bg-sidebar md:block" />}>
          <AppNav
            badge={<Suspense fallback={null}><NeedsYouBadge /></Suspense>}
            admin={<Suspense fallback={null}><SystemLink /></Suspense>}
            status={<Suspense fallback={null}><StatusChip /></Suspense>}
            demoPill={<Suspense fallback={null}><DemoPill /></Suspense>}
            demoToggle={<Suspense fallback={null}><DemoMenuToggle /></Suspense>}
          />
        </Suspense>
        <div className="flex min-w-0 flex-1 flex-col">
          <Suspense>{children}</Suspense>
        </div>
        <NotificationBell />
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
