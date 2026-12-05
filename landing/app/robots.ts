import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

// rendered once at build time; required for the static export (npm run export)
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    ...(siteUrl ? { sitemap: new URL("/sitemap.xml", siteUrl).href } : {}),
  };
}
