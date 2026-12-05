import Link from "next/link";
import { MeshMark } from "@/components/ui/mesh-mark";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { api, settle } from "@/lib/api/client";
import { ago } from "@/lib/format";
import { LiveRefresh } from "./live-refresh";
import { NavTabs } from "./nav-tabs";

const SESSION_REASON: Record<string, string> = {
  REGULAR_HOURS: "regular hours",
  WEEKEND: "weekend",
  HOLIDAY: "holiday",
  BEFORE_OPEN: "before open",
  AFTER_CLOSE: "after close",
  OUTSIDE_CALENDAR: "outside calendar",
};

// One line of truth on every page: is the bot running, how, and on what prices. Phones keep the
// state, mode and any open breaker; the rest joins from sm, so the header stays one short line.
export async function AppHeader() {
  const [status, health] = await Promise.all([settle(api.status()), settle(api.health())]);

  return (
    <header className="z-40 border-b border-border bg-canvas lg:sticky lg:top-0">
      <div className="mx-auto flex max-w-[80rem] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 pt-3 lg:px-10">
        <Link href="/" className="inline-flex min-h-11 items-center gap-2.5 font-semibold tracking-[-0.03em]">
          <MeshMark />
          EquityMesh
          <span className="font-mono text-xs font-normal tracking-normal text-muted">Operator</span>
        </Link>

        {!status.ok || !health.ok ? (
          <p className="font-mono text-xs">
            <StatusIndicator status="rejected" label="API unreachable" />
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-muted">
            {health.data.bot.alive ? (
              <StatusIndicator status="pass" label="Bot running" />
            ) : (
              <StatusIndicator status="rejected" label="Bot stalled" />
            )}
            <span className="hidden tabular sm:inline">{health.data.bot.lastCycleAt ? `last cycle ${ago(health.data.bot.lastCycleAgeSec)}` : "no cycles yet"}</span>
            <span aria-hidden="true" className="hidden sm:inline">
              ·
            </span>
            <span>{status.data.mode === "LIVE" ? "Live" : status.data.mode === "DRY_RUN" ? "Dry run" : "Mode n/a"}</span>
            {status.data.session ? (
              <span className="hidden sm:contents">
                <span aria-hidden="true">·</span>
                <span>
                  Market {status.data.session.state === "OPEN" ? "open" : "closed"}
                  {status.data.session.state !== "OPEN" && status.data.session.reason ? `, ${SESSION_REASON[status.data.session.reason] ?? status.data.session.reason}` : ""}
                </span>
              </span>
            ) : null}
            {status.data.breakerOpen ? (
              <StatusIndicator status="warning" label="Breaker open" />
            ) : (
              <span className="hidden sm:contents">
                <span aria-hidden="true">·</span>
                <span>Breaker closed</span>
              </span>
            )}
            {status.data.priceSource?.provider === "simulation" ? (
              <span className="hidden rounded-[4px] border border-dashed border-warning/70 px-2 py-0.5 text-[0.6875rem] uppercase tracking-[0.06em] text-warning sm:inline">
                Simulated prices
              </span>
            ) : null}
            <LiveRefresh />
          </div>
        )}
      </div>
      <div className="mx-auto max-w-[80rem] px-3 lg:px-7">
        <NavTabs />
      </div>
    </header>
  );
}
