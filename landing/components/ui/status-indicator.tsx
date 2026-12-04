import { CircleCheck, CircleDashed, CircleX, TriangleAlert, Wrench, CircleDot } from "lucide-react";

export type Status = "pass" | "pending" | "rejected" | "warning" | "live" | "partial" | "planned";

// Icon + text on every status so nothing relies on color alone.
const MAP: Record<Status, { label: string; Icon: typeof CircleCheck; tone: string }> = {
  pass: { label: "Pass", Icon: CircleCheck, tone: "text-success" },
  pending: { label: "Pending", Icon: CircleDashed, tone: "text-muted" },
  rejected: { label: "Rejected", Icon: CircleX, tone: "text-danger" },
  warning: { label: "Warning", Icon: TriangleAlert, tone: "text-warning" },
  live: { label: "Live", Icon: CircleCheck, tone: "text-success" },
  partial: { label: "Partial", Icon: CircleDot, tone: "text-warning" },
  planned: { label: "Planned", Icon: Wrench, tone: "text-muted" },
};

export function StatusIndicator({ status, label, className = "" }: { status: Status; label?: string; className?: string }) {
  const { label: fallback, Icon, tone } = MAP[status];
  return (
    <span className={`inline-flex items-center gap-1.5 font-mono text-xs font-medium uppercase tracking-[0.06em] ${tone} ${className}`}>
      <Icon aria-hidden="true" size={14} strokeWidth={2} />
      {label ?? fallback}
    </span>
  );
}
