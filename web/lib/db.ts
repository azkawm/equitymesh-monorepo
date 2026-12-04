import { openDb, type Db } from "@equitymesh/db";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * One database connection per server process. The web app only reads; the bot and the
 * indexer write. Tables are created on first open if the web app happens to start first.
 */
let pending: Promise<Db> | null = null;

/** DATABASE_URL, else <repo>/data/equitymesh.db (the app runs from web/). */
export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? pathToFileURL(path.resolve(process.cwd(), "..", "data", "equitymesh.db")).href;
}

export function getDb(): Promise<Db> {
  pending ??= openDb({ url: databaseUrl(), authToken: process.env.DATABASE_AUTH_TOKEN }).catch((err: unknown) => {
    pending = null; // retry on the next request
    throw err;
  });
  return pending;
}

/** Tests only: drop the cached connection. */
export function resetDbForTests(): void {
  pending = null;
}
