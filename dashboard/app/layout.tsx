import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AppHeader } from "@/components/shell/app-header";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "EquityMesh Operator", template: "%s · EquityMesh Operator" },
  description: "Operator view of the EquityMesh arbitrage bot: cycles, trades, markets and inventory.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#050505", colorScheme: "dark" };

// every page reads the live API at request time; nothing is prerendered at build
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:rounded-[4px] focus:bg-surface-raised focus:px-4 focus:py-3"
        >
          Skip to Content
        </a>
        <AppHeader />
        <main id="main" className="mx-auto max-w-[80rem] px-6 pb-20 pt-10 lg:px-10">
          {children}
        </main>
        <footer className="border-t border-border">
          <p className="mx-auto max-w-[80rem] px-6 py-6 font-mono text-xs text-muted lg:px-10">
            Read-only view of the bot&apos;s database through the EquityMesh API (docs/API.md). Amounts in mUSDT; testnet prototype.
          </p>
        </footer>
      </body>
    </html>
  );
}
