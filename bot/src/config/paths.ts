import path from "node:path";
import { fileURLToPath } from "node:url";

/** bot/ */
export const BOT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** repository root (parent of bot/ and contracts/) */
export const REPO_ROOT = path.resolve(BOT_ROOT, "..");
export const CONTRACTS_DIR = path.join(REPO_ROOT, "contracts");
export const DEPLOYMENTS_DIR = path.join(CONTRACTS_DIR, "deployments");
