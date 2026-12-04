/**
 * Placeholder home page: the dashboard UI is built here (see docs/API.md for the data).
 * Lists the read-only API so the endpoints are easy to try in a browser.
 */
const ENDPOINTS = [
  ["/api/health", "Is the bot producing cycles?"],
  ["/api/status", "Mode, stocks, venues, US session, breaker, last cycle"],
  ["/api/markets", "Latest prices per stock and venue"],
  ["/api/metrics?window=24h", "Dashboard metrics"],
  ["/api/trades", "Trades with legs and explorer links"],
  ["/api/cycles", "Every cycle, newest first"],
  ["/api/inventory", "Bot balances per chain, valued in USD"],
  ["/api/prices/reference?ticker=NVDA", "Reference price history"],
  ["/api/prices/pools?ticker=NVDA", "Pool price candles per chain (indexer)"],
  ["/api/prices/gap?ticker=NVDA", "Cross-chain gap over time (indexer)"],
  ["/api/prices/oracle?ticker=NVDA", "On-chain oracle updates (indexer)"],
  ["/api/swaps", "Every swap on our pools: bot, noise, others (indexer)"],
  ["/api/indexer", "Indexer progress per chain"],
  ["/api/events", "Live stream of cycles (server-sent events)"],
] as const;

export default function Home() {
  return (
    <main style={{ maxWidth: 760, margin: "48px auto", padding: "0 24px", lineHeight: 1.5 }}>
      <h1 style={{ marginBottom: 4 }}>EquityMesh</h1>
      <p style={{ marginTop: 0, color: "#555" }}>Dashboard coming soon. Read-only API (docs/API.md):</p>
      <ul>
        {ENDPOINTS.map(([href, text]) => (
          <li key={href}>
            <a href={href}>
              <code>{href}</code>
            </a>{" "}
            {text}
          </li>
        ))}
      </ul>
    </main>
  );
}
