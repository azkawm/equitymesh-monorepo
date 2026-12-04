import type { Outcome } from "@/lib/types/cycle-record";
import { StatusIndicator, type Status } from "./status-indicator";

// Every outcome gets an icon and its own word, so a row never depends on color alone.
const MAP: Record<Outcome, { status: Status; label: string }> = {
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
};

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  const { status, label } = MAP[outcome];
  return <StatusIndicator status={status} label={label} />;
}

export const OUTCOMES = Object.keys(MAP) as Outcome[];
