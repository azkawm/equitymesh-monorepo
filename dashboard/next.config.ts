import type { NextConfig } from "next";
import path from "node:path";
import { BASE_PATH } from "./lib/base-path";

// EQUITYMESH_API_URL points the UI at another deployment of the API (e.g. the public one while
// developing without a local database). When set, the browser's /api/* calls (the live event
// stream) are proxied there too, ahead of this app's own route handlers. Unset in production:
// the UI and the API are the same app.
const remoteApi = process.env.EQUITYMESH_API_URL?.replace(/\/+$/, "");

const nextConfig: NextConfig = {
  // pages and route handlers live under /app (lib/base-path.ts)
  basePath: BASE_PATH,
  reactStrictMode: true,
  poweredByHeader: false,
  // app/api reads the shared SQLite database through the @equitymesh/db workspace package
  outputFileTracingRoot: path.join(import.meta.dirname, ".."),
  transpilePackages: ["@equitymesh/db", "@equitymesh/core"],
  serverExternalPackages: ["@libsql/client", "libsql"],
  async rewrites() {
    // sign-in and the assistant stay on this app: they need its database and accept POST, which the remote API refuses
    return remoteApi
      ? { beforeFiles: [{ source: "/api/:path((?!auth/|assistant/).*)", destination: `${remoteApi}/api/:path` }], afterFiles: [], fallback: [] }
      : [];
  },
};

export default nextConfig;
