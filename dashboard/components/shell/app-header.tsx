import { Database } from "lucide-react";
import Link from "next/link";
import { MeshMark } from "@/components/ui/mesh-mark";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { DATA_SOURCE, latestCycle } from "@/lib/data";
import { timeUtc } from "@/lib/format";
import { NavTabs } from "./nav-tabs";

// Header: product, where the data comes from, and the bot's state in one line.
export async function AppHeader() {
  const latest = await latestCycle();

  return (
    // sticky from sm up only: on phones the wrapped header is too tall to pin
    <header className="z-40 border-b border-border bg-canvas sm:sticky sm:top-0">
      <div className="mx-auto flex max-w-[80rem] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 pt-3 lg:px-10">
        <Link href="/" className="inline-flex min-h-11 items-center gap-2.5 font-semibold tracking-[-0.03em]">
          <MeshMark />
          EquityMesh
          <span className="font-mono text-xs font-normal tracking-normal text-muted">Operator</span>
        </Link>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          {latest ? (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-muted">
              <span>{latest.mode === "LIVE" ? "Live" : "Dry run"}</span>
              <span aria-hidden="true">·</span>
              {latest.breaker.open ? (
                <StatusIndicator status="warning" label="Breaker open" />
              ) : (
                <StatusIndicator status="pass" label="Breaker closed" />
              )}
              <span aria-hidden="true">·</span>
              <span className="tabular">Last cycle {timeUtc(latest.finishedAt)}</span>
            </p>
          ) : (
            <p className="font-mono text-xs text-muted">No cycles yet</p>
          )}
          <span
            title={DATA_SOURCE.detail}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-dashed border-warning/70 px-2 py-1 font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-warning"
          >
            <Database aria-hidden="true" size={12} />
            {DATA_SOURCE.label}
          </span>
        </div>
      </div>
      <div className="mx-auto max-w-[80rem] px-3 lg:px-7">
        <NavTabs />
      </div>
    </header>
  );
}
