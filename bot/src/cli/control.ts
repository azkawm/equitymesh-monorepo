/**
 * Change the bot's control settings from a terminal (the no-AI path). Talks to the same control API a
 * chat AI uses (docs/CONTROL_API.md), so the limits, the log and the result are identical.
 *
 *   npm run control -- show
 *   npm run control -- threshold 3                      minimum net profit 3 mUSDT, every stock
 *   npm run control -- threshold 2.5 ZM --ttl 3600      one stock, for an hour
 *   npm run control -- threshold clear [ZM]
 *   npm run control -- pause unichain --reason "RPC failing"      (24 h unless --ttl <seconds>)
 *   npm run control -- resume unichain
 *   npm run control -- gap 1.5 ZM                       only consider ZM when its gap is at least 1.5%
 *   npm run control -- gap clear ZM
 *   npm run control -- focus base sepolia               only these chains (24 h unless --ttl)
 *   npm run control -- focus clear
 *   npm run control -- reset
 *
 * Environment: CONTROL_TOKEN (required to change anything), CONTROL_API_URL (default
 * http://127.0.0.1:3001/app, the dashboard's base path), CONTROL_ACTOR (default "operator"). On the server:
 *   docker compose exec bot tsx src/cli/control.ts show
 */
import { pathToFileURL } from "node:url";

const USAGE = `usage: control show | threshold <amount|clear> [TICKER] | gap <percent|clear> [TICKER] | pause <chain> | resume <chain> | focus <chain> <chain> [...] | focus clear | reset
options: --ttl <seconds>  --reason "<why>"
chains: a chain id, or base | unichain | sepolia | hedera`;

export const CHAIN_WORDS: Record<string, number> = { base: 84532, unichain: 1301, sepolia: 11155111, hedera: 296 };

export type ParsedControl = { kind: "show" } | { kind: "command"; body: Record<string, unknown> };

export function parseControlArgs(argv: string[], chains: Record<string, number> = CHAIN_WORDS): ParsedControl {
  const words: string[] = [];
  const extra: Record<string, unknown> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--ttl") {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v <= 0) throw new Error("--ttl needs a whole number of seconds");
      extra.ttlSec = v;
    } else if (a === "--reason") {
      extra.reason = argv[++i] ?? "";
    } else words.push(a);
  }
  const chain = (w: string | undefined): number => {
    const id = w !== undefined && /^\d+$/.test(w) ? Number(w) : chains[(w ?? "").toLowerCase()];
    if (id === undefined) throw new Error(`unknown chain "${w ?? ""}" (${Object.keys(chains).join(" | ")} or a chain id)`);
    return id;
  };
  const cmd = (body: Record<string, unknown>): ParsedControl => ({ kind: "command", body: { ...body, ...extra } });
  const [verb, a, b] = words;
  switch (verb) {
    case "show":
      return { kind: "show" };
    case "threshold":
      if (a === undefined) break;
      if (a === "clear") return cmd({ action: "clear_min_net_profit", ...(b ? { ticker: b.toUpperCase() } : {}) });
      return cmd({ action: "set_min_net_profit", value: a, ...(b ? { ticker: b.toUpperCase() } : {}) });
    case "gap": {
      if (a === undefined) break;
      if (a === "clear") return cmd({ action: "clear_min_gap", ...(b ? { ticker: b.toUpperCase() } : {}) });
      if (!/^\d+(\.\d{1,2})?$/.test(a)) throw new Error(`gap takes a percent with up to 2 decimals, e.g. 1.5 (got "${a}")`);
      return cmd({ action: "set_min_gap", bps: Math.round(Number(a) * 100), ...(b ? { ticker: b.toUpperCase() } : {}) });
    }
    case "pause":
      return cmd({ action: "pause_chain", chainId: chain(a) });
    case "resume":
      return cmd({ action: "resume_chain", chainId: chain(a) });
    case "focus":
      if (a === "clear") return cmd({ action: "clear_focus" });
      if (words.length < 3) break;
      return cmd({ action: "focus_chains", chainIds: words.slice(1).map(chain) });
    case "reset":
      return cmd({ action: "reset" });
  }
  throw new Error(USAGE);
}

type View = {
  writable: boolean;
  settings: {
    minNetProfit: { global: { value: string; actor: string } | null; perStock: Record<string, { value: string }> };
    /** absent on an API older than the gap setting */
    minGapBps?: { global: { value: string } | null; perStock: Record<string, { value: string }> };
    pausedChains: { chainId: number; expiresAt: string | null; reason: string | null }[];
    focus: { value: number[]; expiresAt: string | null } | null;
  };
  applied: { at: string; effective: { activeChainIds: number[]; minNetProfit: Record<string, string>; ignored: string[] } } | null;
  error?: string;
};

function print(v: View) {
  const s = v.settings;
  console.log(`threshold  ${s.minNetProfit.global ? `${s.minNetProfit.global.value} mUSDT (all stocks)` : "bot default"}${Object.entries(s.minNetProfit.perStock).map(([t, e]) => `, ${t} ${e.value}`).join("")}`);
  const gap = s.minGapBps;
  const pct = (bps: string) => `${Number(bps) / 100}%`;
  console.log(`min gap    ${gap?.global ? `${pct(gap.global.value)} (all stocks)` : "none"}${Object.entries(gap?.perStock ?? {}).map(([t, e]) => `, ${t} ${pct(e.value)}`).join("")}`);
  console.log(`paused     ${s.pausedChains.length ? s.pausedChains.map((p) => `${p.chainId} until ${p.expiresAt ?? "changed"}${p.reason ? ` (${p.reason})` : ""}`).join(", ") : "none"}`);
  console.log(`focus      ${s.focus ? `${s.focus.value.join(", ")} until ${s.focus.expiresAt ?? "changed"}` : "none"}`);
  if (v.applied) {
    console.log(`bot (${v.applied.at}): trading chains ${v.applied.effective.activeChainIds.join(", ")}; min net ${Object.entries(v.applied.effective.minNetProfit).map(([t, x]) => `${t} ${x}`).join(", ")}`);
    for (const i of v.applied.effective.ignored) console.log(`  ignored: ${i}`);
  } else console.log("bot: has not reported yet");
  if (!v.writable) console.log("note: changes are off (CONTROL_TOKEN is not set for the API)");
}

async function main() {
  const parsed = parseControlArgs(process.argv.slice(2));
  const base = (process.env.CONTROL_API_URL ?? "http://127.0.0.1:3001/app").replace(/\/+$/, "");
  const url = `${base}/api/control`;
  let res: Response;
  if (parsed.kind === "show") res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  else {
    const token = process.env.CONTROL_TOKEN;
    if (!token) throw new Error("CONTROL_TOKEN is not set (it is in ops.env on the server)");
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ actor: process.env.CONTROL_ACTOR ?? "operator", ...parsed.body }),
      signal: AbortSignal.timeout(10_000),
    });
  }
  const body = (await res.json()) as View;
  if (!res.ok) throw new Error(`${res.status}: ${body.error ?? "request failed"}`);
  if (parsed.kind === "command") console.log("done: the bot applies it within ~15 s");
  print(body);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
