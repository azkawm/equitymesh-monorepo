import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  // monorepo: trace files from the repo root (packages/db lives outside web/)
  outputFileTracingRoot: path.join(import.meta.dirname, ".."),
  // the shared db package ships TypeScript source
  transpilePackages: ["@equitymesh/db"],
  // libsql loads a native binary: keep it out of the bundle
  serverExternalPackages: ["@libsql/client", "libsql"],
  poweredByHeader: false,
};

export default config;
