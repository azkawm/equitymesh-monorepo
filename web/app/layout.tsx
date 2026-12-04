import type { ReactNode } from "react";

export const metadata = { title: "EquityMesh", description: "Cross-chain tokenized US stock arbitrage on Uniswap v4" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0 }}>{children}</body>
    </html>
  );
}
