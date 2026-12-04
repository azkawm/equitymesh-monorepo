type Props = {
  label: string;
  value: string;
  hint?: string;
  tone?: "default" | "success" | "danger" | "warning" | "muted";
  emphasis?: boolean;
};

const TONE = {
  default: "text-text",
  success: "text-success",
  danger: "text-danger",
  warning: "text-warning",
  muted: "text-muted",
};

export function Metric({ label, value, hint, tone = "default", emphasis = false }: Props) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={`text-right font-mono tabular ${emphasis ? "text-lg font-medium" : "text-sm"} ${TONE[tone]}`}>
        {value}
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </dd>
    </div>
  );
}
