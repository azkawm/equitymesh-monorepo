import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // `npm run export -w landing` writes a static copy of the site to landing/out/
  // (plain HTML/CSS/JS, servable from any static host). Normal builds are unchanged.
  ...(process.env.STATIC_EXPORT === "1" ? { output: "export" as const } : {}),
};

export default nextConfig;
