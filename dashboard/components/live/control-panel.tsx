import { Panel } from "@/components/ui/page-header";
import type { ControlView } from "@/lib/api/types";
import { ago, ageSec } from "@/lib/format";
import { chainName } from "@/lib/server/chains";

// What an operator or a chat AI has changed (docs/CONTROL_API.md) and what the bot is doing with it.
// Read-only here on purpose: this dashboard is public; changes go through the control API.

const until = (iso: string | null) => (iso === null ? "until changed" : `until ${iso.slice(0, 16).replace("T", " ")} UTC`);
const ACTION: Record<string, string> = {
  set_min_net_profit: "set min net profit",
  clear_min_net_profit: "cleared min net profit",
  set_min_gap: "set min gap",
  clear_min_gap: "cleared min gap",
  pause_chain: "paused",
  resume_chain: "resumed",
  focus_chains: "focus",
  clear_focus: "cleared focus",
  reset: "reset",
};

function describeChange(l: ControlView["log"][number]): string {
  const what = ACTION[l.action] ?? l.action;
  if (l.key.startsWith("pause:")) return `${l.newValue === null ? "resumed" : "paused"} ${chainName(Number(l.key.slice(6)))}`;
  if (l.key === "focus") return l.newValue === null ? "cleared focus" : `focus on ${l.newValue.split(",").map((id) => chainName(Number(id))).join(", ")}`;
  const stock = l.key.includes(":") ? ` for ${l.key.split(":")[1]}` : "";
  if (l.key.startsWith("min_gap_bps")) {
    const pct = (v: string | null) => (v === null ? "none" : `${Number(v) / 100}%`);
    return l.newValue === null ? `cleared min gap${stock}` : `set min gap${stock}: ${pct(l.oldValue)} → ${pct(l.newValue)}`;
  }
  return l.newValue === null ? `cleared min net profit${stock}` : `${what}${stock}: ${l.oldValue ?? "default"} → ${l.newValue} mUSDT`;
}

export function ControlPanel({ control }: { control: ControlView }) {
  const s = control.settings;
  const eff = control.applied?.effective ?? null;
  const base = control.applied?.defaultMinNetProfit ?? null;
  const custom = eff && base !== null ? Object.entries(eff.minNetProfit).filter(([, v]) => v !== base) : [];
  // minGapBps is missing in answers from an API older than the gap setting
  const gaps = Object.entries(eff?.minGapBps ?? {}).filter(([, v]) => v > 0);
  const untouched =
    !s.minNetProfit.global && Object.keys(s.minNetProfit.perStock).length === 0 && !s.minGapBps?.global && Object.keys(s.minGapBps?.perStock ?? {}).length === 0 && s.pausedChains.length === 0 && !s.focus;

  return (
    <Panel
      title="Bot Settings"
      meta={
        <span className="font-mono text-xs text-muted">
          {control.applied ? `applied by the bot ${ago(ageSec(control.applied.at))}` : "the bot has not reported yet"} · changes {control.writable ? "on" : "off"}
        </span>
      }
    >
      <div className="grid gap-x-8 gap-y-5 p-5 md:grid-cols-[1fr_1fr_1.4fr]">
        <div>
          <p className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted">Min net profit to trade</p>
          <p className="mt-1.5 font-mono text-lg tabular">
            {base === null ? "n/a" : `${base} mUSDT`}
            <span className="ml-2 text-xs text-muted">bot default</span>
          </p>
          {custom.length > 0 ? (
            <ul className="mt-1 font-mono text-sm tabular text-warning">
              {custom.map(([t, v]) => (
                <li key={t}>
                  {t}: {v} mUSDT
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-muted">No stock has a stricter threshold.</p>
          )}
          {gaps.length > 0 ? (
            <>
              <p className="mt-4 font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted">Min gap to consider</p>
              <ul className="mt-1 font-mono text-sm tabular text-warning">
                {gaps.map(([t, v]) => (
                  <li key={t}>
                    {t}: {v / 100}%
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>

        <div>
          <p className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted">Chains</p>
          {eff && control.applied ? (
            <ul className="mt-1.5 space-y-1 text-sm">
              {control.applied.chains.map((c) => {
                const skipped = eff.skippedChains.find((x) => x.chainId === c.chainId);
                const pause = s.pausedChains.find((p) => p.chainId === c.chainId);
                return (
                  <li key={c.chainId} className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className={skipped ? "text-muted line-through" : "text-text"}>{c.name}</span>
                    <span className={`font-mono text-xs ${skipped ? "text-warning" : "text-success"}`}>
                      {skipped ? `${skipped.why}${pause ? ` ${until(pause.expiresAt)}` : s.focus ? ` ${until(s.focus.expiresAt)}` : ""}` : "trading"}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-sm text-muted">Shown after the bot&apos;s next cycle.</p>
          )}
          {eff?.ignored.map((i) => (
            <p key={i} className="mt-2 text-xs text-warning">
              {i}
            </p>
          ))}
        </div>

        <div>
          <p className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted">Latest changes</p>
          {control.log.length === 0 ? (
            <p className="mt-1.5 text-sm text-muted">{untouched ? "Nothing has been changed: the bot runs on its own settings." : "No changes logged."}</p>
          ) : (
            <ol className="mt-1.5 space-y-2">
              {control.log.slice(0, 4).map((l) => (
                <li key={l.id} className="row-in text-sm">
                  <span className="text-text">{describeChange(l)}</span>
                  <span className="block font-mono text-xs text-muted">
                    {l.actor} · {ago(ageSec(l.at))}
                    {l.reason ? ` · “${l.reason}”` : ""}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Panel>
  );
}
