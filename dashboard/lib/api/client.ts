// The only way screens read data: the read-only HTTP API (docs/API.md). Server components call
// these; nothing is cached across requests, so every render shows the database as it is now.
// Within one render, the same URL is fetched once (React cache): the header and the page share
// /api/status and /api/health.
//
// Base URL: EQUITYMESH_API_URL, else this app itself (production: UI and API are one Next app,
// `next start -p 3001`).
import type {
  CyclePage,
  GapResponse,
  Health,
  IndexerStatus,
  Inventory,
  MarketLatest,
  MetricsResponse,
  OracleLatest,
  PoolsResponse,
  ReferenceResponse,
  Status,
  SwapPage,
  TradePage,
  Window,
} from "./types";
import { cache } from "react";
import type { CycleRecord } from "../types/cycle-record";

export function apiBase(): string {
  const env = process.env.EQUITYMESH_API_URL?.replace(/\/+$/, "");
  return env || `http://127.0.0.1:${process.env.PORT ?? 3001}`;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly path: string,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | undefined | null>;

async function get<T>(path: string, params: Params = {}): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  return fetchJson(`${apiBase()}/api${path}${qs.size ? `?${qs}` : ""}`, path) as Promise<T>;
}

const fetchJson = cache(async (url: string, path: string): Promise<unknown> => {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new ApiError(0, `API unreachable (${e instanceof Error ? e.message : "network error"})`, path);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`, path);
  }
  return res.json();
});

export const api = {
  health: () => get<Health>("/health"),
  status: () => get<Status>("/status"),
  markets: () => get<{ items: MarketLatest[] }>("/markets").then((r) => r.items),
  metrics: (q: { window?: Window; ticker?: string; mode?: string } = {}) => get<MetricsResponse>("/metrics", q),
  cycles: (q: { ticker?: string; outcome?: string; mode?: string; before?: string; limit?: number } = {}) => get<CyclePage>("/cycles", q),
  /** null when the cycle does not exist */
  cycle: (id: string) =>
    get<CycleRecord>(`/cycles/${encodeURIComponent(id)}`).catch((e: unknown) => {
      if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return null;
      throw e;
    }),
  trades: (q: { ticker?: string; mode?: string; before?: string; limit?: number } = {}) => get<TradePage>("/trades", q),
  inventory: () => get<Inventory>("/inventory"),
  indexer: () => get<IndexerStatus>("/indexer"),
  oracleLatest: () => get<OracleLatest>("/prices/oracle/latest"),
  swaps: (q: { ticker?: string; chainId?: number; trader?: string; before?: string; limit?: number } = {}) => get<SwapPage>("/swaps", q),
  gap: (ticker: string, window: Window) => get<GapResponse>("/prices/gap", { ticker, window }),
  pools: (ticker: string, window: Window) => get<PoolsResponse>("/prices/pools", { ticker, window }),
  reference: (q: { ticker: string; from?: string; to?: string; limit?: number }) => get<ReferenceResponse>("/prices/reference", q),
};

/** Settle one call without letting it take the whole page down: the screen shows that part's error. */
export async function settle<T>(p: Promise<T>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await p };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export const WINDOWS: Window[] = ["1h", "24h", "7d", "30d", "all"];
export const isWindow = (v: string | undefined): v is Window => WINDOWS.includes(v as Window);
