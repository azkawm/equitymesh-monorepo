import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // app/api reads the shared SQLite database through the @equitymesh/db workspace package
  outputFileTracingRoot: path.join(import.meta.dirname, ".."),
  transpilePackages: ["@equitymesh/db"],
  serverExternalPackages: ["@libsql/client", "libsql"],
};

export default nextConfig;
