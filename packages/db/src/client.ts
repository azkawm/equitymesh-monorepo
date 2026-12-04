import { createClient, type Client } from "@libsql/client";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { migrate } from "./schema";

/**
 * One SQLite database shared by the bot (writes cycles), the indexer (writes chain events) and the
 * web API (reads). Local file by default; a libsql/Turso URL works the same way (DATABASE_URL +
 * DATABASE_AUTH_TOKEN), so moving to a hosted database needs no code change.
 */
export type Db = Client;

/** <repo>/data/equitymesh.db, whichever workspace opens it. */
export const DEFAULT_DATABASE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../data/equitymesh.db");

export function defaultDatabaseUrl(): string {
  return pathToFileURL(DEFAULT_DATABASE_PATH).href;
}

export interface OpenDbOptions {
  /** file:..., libsql://..., or ":memory:" (tests). Default: DATABASE_URL, else <repo>/data/equitymesh.db. */
  url?: string;
  authToken?: string;
  /** Create / upgrade tables (default true). Readers can skip it. */
  migrate?: boolean;
}

export async function openDb(opts: OpenDbOptions = {}): Promise<Db> {
  const url = opts.url ?? process.env.DATABASE_URL ?? defaultDatabaseUrl();
  const local = url.startsWith("file:");
  if (local) {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(path.dirname(fileURLToPath(url)), { recursive: true });
  }
  const db = createClient({ url, authToken: opts.authToken ?? process.env.DATABASE_AUTH_TOKEN });
  if (local) {
    // WAL: the bot and indexer write while the API reads, from separate processes
    await db.execute("PRAGMA journal_mode = WAL");
    await db.execute("PRAGMA busy_timeout = 5000");
  }
  if (opts.migrate !== false) await migrate(db);
  return db;
}
