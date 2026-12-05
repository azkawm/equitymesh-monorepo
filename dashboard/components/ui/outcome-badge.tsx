import { StatusIndicator, type Status } from "./status-indicator";

// Every outcome gets an icon and its own word, so a row never depends on color alone.
const MAP: Record<string, { status: Status; label: string }> = {
  EXECUTED: { status: "pass", label: "Executed" },
  SIMULATED: { status: "live", label: "Simulated" },
  NO_ACTION: { status: "pending", label: "No action" },
  WAIT: { status: "pending", label: "Wait" },
  SKIPPED: { status: "pending", label: "Skipped" },
  STALE: { status: "warning", label: "Stale" },
  REJECTED: { status: "rejected", label: "Rejected" },
  PARTIAL: { status: "warning", label: "Partial" },
  FAILED: { status: "rejected", label: "Failed" },
  HALTED: { status: "warning", label: "Halted" },
  TIMEOUT: { status: "warning", label: "Timeout" },
};

export function OutcomeBadge({ outcome }: { outcome: string }) {
  const m = MAP[outcome] ?? { status: "pending" as Status, label: outcome.toLowerCase().replace(/_/g, " ") };
  return <StatusIndicator status={m.status} label={m.label} />;
}

/** Outcomes the /api/cycles filter accepts (dashboard/app/api/cycles/route.ts). */
export const OUTCOMES = ["EXECUTED", "SIMULATED", "PARTIAL", "REJECTED", "STALE", "FAILED", "NO_ACTION", "WAIT", "SKIPPED", "HALTED", "TIMEOUT"];
