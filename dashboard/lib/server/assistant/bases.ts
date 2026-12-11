import { apiBase } from "../../api/client";
import { BASE_PATH } from "../../base-path";

/** Where the assistant reads data: the same read-only API the pages use (EQUITYMESH_API_URL, else this app). */
export const readBase = () => apiBase();

/** Where changes go: the control API on this server (under the base path); POST never passes the public nginx sites. */
export const controlBase = () => (process.env.CONTROL_API_URL?.replace(/\/+$/, "") || `http://127.0.0.1:${process.env.PORT ?? 3001}${BASE_PATH}`);
