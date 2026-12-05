import { ArrowUpRight, Bot, Waves } from "lucide-react";
import { chainColor } from "@/lib/chain-colors";
import type { TapeItem } from "@/lib/mesh";

// What just happened on-chain, newest first: noise pushes and the bot's answers. A row that was
// not there on the previous render slides in (CSS on mount), so the list visibly moves with the bot.
export function ActivityTape({ items }: { items: TapeItem[] }) {
  if (items.length === 0) return <p className="px-5 py-6 text-sm text-muted">No swaps indexed yet.</p>;
  return (
    <ol className="divide-y divide-border">
      {items.map((s) => (
        <li key={s.key} className="row-in flex items-center gap-3 px-4 py-2.5">
          <span
            aria-hidden="true"
            className={`grid size-7 shrink-0 place-items-center rounded-full border ${s.who === "bot" ? "border-success/50 text-success" : s.who === "noise" ? "border-warning/50 text-warning" : "border-border-strong text-muted"}`}
          >
            {s.who === "bot" ? <Bot size={14} /> : <Waves size={14} />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm text-text">{s.text}</span>
            <span className="block truncate font-mono text-xs text-muted tabular">
              <span aria-hidden="true" className="mr-1.5 inline-block size-1.5 rounded-full align-middle" style={{ background: chainColor(s.chainId) }} />
              {s.detail}
            </span>
          </span>
          <span className="shrink-0 whitespace-nowrap font-mono text-xs text-muted tabular">{s.agoText}</span>
          {s.href ? (
            <a href={s.href} target="_blank" rel="noreferrer" aria-label={`${s.text}: open the transaction`} className="-m-2 grid size-11 shrink-0 place-items-center text-muted hover:text-text">
              <ArrowUpRight aria-hidden="true" size={15} />
            </a>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
