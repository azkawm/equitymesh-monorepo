import { apiBase } from "../../api/client";

/** Where the assistant reads data: the same read-only API the pages use (EQUITYMESH_API_URL, else this app). */
export const readBase = () => apiBase();

/** Where changes go: the control API on this server; POST never passes the public nginx sites. */
export const controlBase = () => (process.env.CONTROL_API_URL?.replace(/\/+$/, "") || `http://127.0.0.1:${process.env.PORT ?? 3001}`);
