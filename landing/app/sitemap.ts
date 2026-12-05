import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

// rendered once at build time; required for the static export (npm run export)
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return siteUrl ? [{ url: siteUrl.href, changeFrequency: "monthly", priority: 1 }] : [];
}
